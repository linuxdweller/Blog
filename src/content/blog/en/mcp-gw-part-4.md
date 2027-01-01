---
title: "MCP At Scale: Connecting Thousands Of Agents To Vital Systems (Part 4)"
date: "2026-12-30"
series: { name: "MCP At Scale: Connecting Thousands Of Agents To Vital Systems", slug: "mcp-at-scale", order: 4 }
tag: { displayName: "K8s", uriName: "k8s" }
description: "A LiteLLM-based MCP gateway which authorizes every tool call with an OPA policy"
---

**This series is about comparing LiteLLM and Agentgateway as centralized MCP gateways.**

We take a list of requirements and compare how well Agentgateway and LiteLLM can handle them.

This is part 4 of the series. It is focused on using [LiteLLM](https://www.litellm.ai/) as an MCP gateway per the requirements
and decisions covered in [part 1](/en/posts/mcp-gw-part-1) and the policy model covered in [part 2](/en/posts/mcp-gw-part-2).
It is the LiteLLM counterpart of [part 3](/en/posts/mcp-gw-part-3).

## Request Flow

This is the request flow as shown in [part 1](/en/posts/mcp-gw-part-1). It is shown again as reference to make the following sections easier to read:

<picture>
  <source media="(max-width: 640px)" srcset="/mcp-gw-request-flow-mobile.svg">
  <img src="/mcp-gw-request-flow.svg" alt="Request flow: an agent sends an MCP request with a bearer JWT to the MCP gateway, which verifies the token via JWKS, asks OPA for the allowed tools based on the JWT claims, filters tools/list and authorizes tools/call, calls the upstream MCP server with a backend credential, and returns the result to the agent.">
</picture>

1. Each agent gets its own unique JWT, a Kubernetes ServiceAccount-style token carrying the agent's namespace and ServiceAccount name.
2. Agents make an MCP request to the MCP gateway (LiteLLM) with the JWT.
3. LiteLLM decides which tools the agent can access based on its JWT claims and an OPA policy.
4. If allowed, the request is forwarded to upstream MCP servers (K8s and Grafana).

To read more about the OPA policy and how it works, check out [part 2](/en/posts/mcp-gw-part-2).

## LiteLLM Deployment

LiteLLM is a Python application and requires Postgres:

<picture>
  <source media="(max-width: 640px)" srcset="/mcp-gw-litellm-mobile.svg">
  <img src="/mcp-gw-litellm.svg" alt="LiteLLM deployment: a Service routes to the litellm container in a pod that also runs an OPA sidecar. ConfigMaps provide custom_auth.py to litellm and the policy to OPA, and Secrets provide credentials to litellm. Litellm calls OPA over REST, stores state in Postgres, which a migrations Job prepares, fetches the JWKS from the auth server and proxies to the Kubernetes MCP server over streamable HTTP and the Grafana MCP server over SSE.">
</picture>

The proxy is installed with the official [`litellm-helm` chart](https://github.com/BerriAI/litellm/pkgs/container/litellm-helm) ([`litellm/values.yaml`](https://github.com/linuxdweller/mcp-gw/blob/main/litellm/values.yaml)), with [additional manifests](https://github.com/linuxdweller/mcp-gw/tree/main/litellm/ops/manifests) for everything around it.

The LiteLLM pod has two containers:

| Container | Image              | Role                                                                          |
| --------- | ------------------ | ----------------------------------------------------------------------------- |
| `litellm` | `litellm:v1.110.4` | MCP aggregator on `:4000` (tools exposed as `k8s_...`, `grafana_...`)         |
| `opa`     | `opa:1.9.0`        | OPA REST API on `127.0.0.1:8181`, loads the policy from the mounted ConfigMap |

The plain `opa:1.9.0` image is used here and not the `-envoy` build, because LiteLLM talks to OPA over its REST API and not over the [Envoy ext_authz plugin](https://github.com/open-policy-agent/opa-envoy-plugin) gRPC API.

Additionally there is a Postgres StatefulSet, migrations Job, ConfigMaps, and ExternalSecrets:

| Resource                 | Role                                           |
| ------------------------ | ---------------------------------------------- |
| Postgres `StatefulSet`   | LiteLLM's DB                                   |
| `litellm-migrations` Job | Prisma migrations for LiteLLM's DB             |
| External Secrets         | Generates the master key, DB password and salt |
| ConfigMaps               | `custom_auth.py` and the OPA policy            |

## The LiteLLM Config

Most of the code is in the [custom auth hook](https://docs.litellm.ai/docs/proxy/custom_auth), and LiteLLM's config stays tiny:

```yaml
proxy_config:
  mcp_servers:
    k8s:
      url: https://mcp-k8s.ops.linuxdweller.com/mcp
      transport: http
      static_headers:
        x-api-key: os.environ/K8S_MCP_API_KEY
    grafana:
      url: https://mcp-grafana.ops.linuxdweller.com/sse
      transport: sse
      auth_type: bearer_token
      authentication_token: os.environ/GRAFANA_MCP_TOKEN
  general_settings:
    master_key: os.environ/PROXY_MASTER_KEY
    custom_auth: custom_auth.user_api_key_auth
```

1. `mcp_servers` has one entry per upstream.
2. `custom_auth` points to a Python function. This is where JWT verification and the OPA call happen, since LiteLLM has no built-in way to verify an arbitrary JWT against a JWKS and map its claims to MCP tool permissions.

## The Custom Auth Hook

[`litellm/custom_auth.py`](https://github.com/linuxdweller/mcp-gw/blob/main/litellm/custom_auth.py) is mounted from a ConfigMap into `/etc/mcpgw` and loaded using `PYTHONPATH`:

```python
import asyncio
import json
import os

import httpx
import jwt
from jwt import PyJWKClient

from litellm.proxy._types import LiteLLM_ObjectPermissionTable, UserAPIKeyAuth

ISSUERS = json.loads(os.environ.get("MCPGW_ISSUERS", "{}"))
AUDIENCE = os.environ.get("MCPGW_AUDIENCE", "mcp-gw")
OPA_URL = os.environ.get("MCPGW_OPA_URL", "http://127.0.0.1:8181/v1/data/opa/authz/result")
JWKS_LIFESPAN = int(os.environ.get("MCPGW_JWKS_LIFESPAN", "300"))
JWKS_TIMEOUT = int(os.environ.get("MCPGW_JWKS_TIMEOUT", "5"))
OPA_TIMEOUT = float(os.environ.get("MCPGW_OPA_TIMEOUT", "3"))

_clients = {}


class _Client(PyJWKClient):
    _last = None

    def fetch_data(self):
        try:
            self._last = super().fetch_data()
        except Exception:
            if self._last is None:
                raise
        return self._last


def _client(issuer):
    if issuer not in _clients:
        _clients[issuer] = _Client(
            ISSUERS[issuer], lifespan=JWKS_LIFESPAN, timeout=JWKS_TIMEOUT
        )
    return _clients[issuer]


def _verify(token):
    issuer = jwt.decode(token, options={"verify_signature": False}).get("iss")
    if issuer not in ISSUERS:
        raise ValueError("untrusted issuer")
    key = _client(issuer).get_signing_key_from_jwt(token).key
    return jwt.decode(
        token,
        key,
        algorithms=["RS256"],
        audience=AUDIENCE,
        issuer=issuer,
        options={"require": ["exp", "iss", "sub", "aud"]},
    )


async def _allowed_tools(claims):
    body = {
        "input": {
            "attributes": {
                "metadataContext": {
                    "filterMetadata": {"envoy.filters.http.jwt_authn": {"jwt_payload": claims}}
                }
            }
        }
    }
    async with httpx.AsyncClient(timeout=OPA_TIMEOUT) as c:
        r = await c.post(OPA_URL, json=body)
    r.raise_for_status()
    result = r.json().get("result")
    if not result or not result.get("allowed"):
        raise ValueError("no tool packages for this identity")
    csv = result["headers"].get("x-allowed-tools", "")
    perms = {}
    for entry in filter(None, csv.split(",")):
        server, _, tool = entry.partition("/")
        perms.setdefault(server, []).append(tool)
    if not perms:
        raise ValueError("no tools for this identity")
    return result["headers"].get("x-tool-packages", ""), perms


async def user_api_key_auth(request, api_key):
    token = api_key[7:] if api_key.lower().startswith("bearer ") else api_key
    try:
        claims = await asyncio.to_thread(_verify, token)
        packages, perms = await _allowed_tools(claims)
    except Exception as e:
        raise Exception("unauthorized") from e
    sa = claims.get("kubernetes.io", {}).get("serviceaccount", {}).get("name", "")
    ns = claims.get("kubernetes.io", {}).get("namespace", "")
    agent = sa.removeprefix("agent-")
    ident = f"{agent}@{ns}"
    return UserAPIKeyAuth(
        api_key=ident,
        user_id=ident,
        metadata={"namespace": ns, "agent": agent, "packages": packages},
        object_permission=LiteLLM_ObjectPermissionTable(
            object_permission_id="op-" + ident,
            mcp_servers=sorted(perms),
            mcp_tool_permissions=perms,
        ),
    )
```

1. Strip `Bearer`, read the unverified `iss` and reject it if it is not in the list of trusted issuers.
2. Fetch the signing key through [`PyJWKClient`](https://pyjwt.readthedocs.io/en/stable/usage.html#retrieve-rsa-signing-keys-from-a-jwks-endpoint) (5 minute cache, falls back to the last good keys if the auth server is down), then verify the RS256 signature, `aud=mcp-gw` and require `exp`, `iss`, `sub` and `aud`.
3. POST the claims to OPA, wrapped in the Envoy `jwt_authn` metadata shape, so the exact same [Rego from part 2](/en/posts/mcp-gw-part-2) works unchanged.
4. Split `x-allowed-tools` into `{server: [tools]}` and return a `UserAPIKeyAuth` with identity `agent@namespace` and an `object_permission` (`mcp_servers` and `mcp_tool_permissions`). LiteLLM enforces tool visibility from that.

Compared to Agentgateway, we write and maintain about 100 lines of Python instead of a `jwtAuth` block, an `extAuthz` block and a one-line CEL expression.

## The OPA Sidecar

Just like in [part 3](/en/posts/mcp-gw-part-3), the OPA container loads the policy from a mounted ConfigMap and watches it for changes, so there is nothing extra to run.

## Testing Locally With Kind

The same testbed from [part 3](/en/posts/mcp-gw-part-3) runs LiteLLM. [`litellm/kind`](https://github.com/linuxdweller/mcp-gw/tree/main/litellm/kind) provides NodePorts and a plain Postgres, and the same [`tests/test_gateway.py`](https://github.com/linuxdweller/mcp-gw/blob/main/tests/test_gateway.py) suite is parametrized by gateway URL.

[`GATEWAYS=litellm hack/test.sh`](https://github.com/linuxdweller/mcp-gw/blob/main/hack/test.sh) runs the whole suite against LiteLLM.
It checks that each agent sees exactly its tools, and that the wrong audience, an expired token, an unknown issuer and an unreachable OPA are all rejected.

## Summary

I think that in short, Agentgateway can do everything with a declarative configuration, while LiteLLM needs custom code and a database to get to the same result:

|                    | Agentgateway                                    | LiteLLM                                  |
| ------------------ | ----------------------------------------------- | ---------------------------------------- |
| Deployed from      | Kustomize                                       | Helm chart + raw manifests               |
| Pod containers     | 2 (`agentgateway`, `opa`)                       | 2 (`litellm`, `opa`)                     |
| State              | none                                            | Postgres StatefulSet + migrations Job    |
| JWT verification   | built-in `jwtAuth`, JWKS fetched by the gateway | `custom_auth.py` (PyJWT + `PyJWKClient`) |
| Policy enforcement | OPA ext_authz Envoy plugin                      | OPA HTTP server                          |

If you found this series interesting, please hit me up on [Linkedin](https://www.linkedin.com/in/amit-friedman-5408b525b/) with your thoughts on it. I am interested
to see how people tackle the problem of a centralized MCP gateway and which tools they choose for that.
