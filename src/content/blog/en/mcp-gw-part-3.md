---
title: "MCP At Scale: Connecting Thousands Of Agents To Vital Systems (Part 3)"
date: "2026-12-29"
series: { name: "MCP At Scale: Connecting Thousands Of Agents To Vital Systems", slug: "mcp-at-scale", order: 3 }
tag: { displayName: "K8s", uriName: "k8s" }
description: "An Agentgateway-based MCP gateway which authorizes every tool call with an OPA policy"
---

**This series is about comparing LiteLLM and Agentgateway as centralized MCP gateways.**

We take a list of requirements and compare how well Agentgateway and LiteLLM can handle them.

This is part 3 of the series. It is focused on using [Agentgateway](https://agentgateway.dev/) as an MCP gateway per the requirements
and decisions covered in [part 1](/en/posts/mcp-gw-part-1) and the policy model covered in [part 2](/en/posts/mcp-gw-part-2).

## Request Flow

This is the request flow as shown in part 1. It is shown again as reference to make the following sections easier to read:

<picture>
  <source media="(max-width: 640px)" srcset="/mcp-gw-request-flow-mobile.svg">
  <img src="/mcp-gw-request-flow.svg" alt="Request flow: an agent sends an MCP request with a bearer JWT to the MCP gateway, which verifies the token via JWKS, asks OPA for the allowed tools based on the JWT claims, filters tools/list and authorizes tools/call, calls the upstream MCP server with a backend credential, and returns the result to the agent.">
</picture>

1. Each agent gets its own unique JWT, a Kubernetes ServiceAccount-style token carrying the agent's namespace and ServiceAccount name.
2. Agents make an MCP request to the MCP gateway (Agentgateway) with the JWT.
3. Agentgateway decides which tools the agent can access based on its JWT claims and an OPA policy.
4. If allowed, the request is forwarded to upstream MCP servers (K8s and Grafana).

To read more about the OPA policy and how it works, check out [part 2](/en/posts/mcp-gw-part-2).

## Agentgateway Deployment

This is the K8s resources diagram for the full deployment. It consists of a single pod with two containers and ConfigMaps ([`agentgateway/ops`](https://github.com/linuxdweller/mcp-gw/tree/main/agentgateway/ops)):

<picture>
  <source media="(max-width: 640px)" srcset="/mcp-gw-agentgateway-mobile.svg">
  <img src="/mcp-gw-agentgateway.svg" alt="Agentgateway deployment: a Service routes to the agentgateway container in a pod that also runs an OPA sidecar that loads its policy from a ConfigMap. Agentgateway fetches the JWKS from the auth server and calls OPA over gRPC ext_authz. Agentgateway proxies to the Kubernetes MCP server over streamable HTTP and the Grafana MCP server over SSE.">
</picture>

Each container is doing a different job:

| Container      | Image                 | Role                                                             |
| -------------- | --------------------- | ---------------------------------------------------------------- |
| `agentgateway` | `agentgateway:v1.8.1` | MCP proxy on `:3000` (tools exposed as `k8s/...`, `grafana/...`) |
| `opa`          | `opa:1.23.3-envoy`    | Envoy ext_authz gRPC plugin on `:9191`, path `opa/authz/result`  |

`opa:1.23.3-envoy` is the [official OPA plugin for Envoy](https://github.com/open-policy-agent/opa-envoy-plugin).
Even though Agentgateway is not Envoy-based, it can use Envoy external authorization plugins.

## The Agentgateway Config Is Almost Nothing

This is how Agentgateway's config looks ([`agentgateway/config.yaml.tmpl`](https://github.com/linuxdweller/mcp-gw/blob/main/agentgateway/config.yaml.tmpl)). I really adore how tiny and readable it is:

```yaml
# yaml-language-server: $schema=https://agentgateway.dev/schema/config
mcp:
  port: 3000
  prefixMode: always
  policies:
    jwtAuth:
      mode: strict
      providers:
        - issuer: https://auth.example.com
          audiences: [mcp-gw]
          jwks: { url: https://auth.example.com/.well-known/jwks.json }
    extAuthz:
      host: localhost:9191
      failureMode: deny
      protocol:
        grpc: {}
    mcpAuthorization:
      rules:
        - 'request.headers["x-allowed-tools"].split(",").exists(t, t == mcp.tool.target + "/" + mcp.tool.name)'
  targets:
    - name: k8s
      mcp:
        host: http://kubernetes-mcp-server.kubernetes-mcp-server.svc:8080/mcp
    - name: grafana
      sse:
        host: grafana-mcp.telemetry-system.svc
        port: 8000
        path: /sse
      policies:
        backendAuth:
          key:
            value: { file: /secrets/grafana-token }
            location: { header: { name: authorization, prefix: "Bearer " } }
```

1. `jwtAuth` has one provider for the auth server (`issuer`, `audiences: [mcp-gw]`, `jwks` URL which Agentgateway fetches by itself).
2. `extAuthz` is set to the OPA plugin listening on `localhost:9191`. The plugin returns `x-allowed-tools` as response header.
3. `mcpAuthorization` is a one-line CEL expression which decides which tools are allowed per client by comparing `x-allowed-tools` (returned by the OPA plugin) with the tools exposed by upstream servers.
4. Per-target `backendAuth`, for the Grafana and K8s MCP servers.

## The OPA Plugin

The OPA external authorization Envoy plugin reads the policy from disk and listens on localhost.

It saves us from writing code for running checks against the policy and keeps the whole setup lean and declarative.

## Testing Locally With Kind

[`hack/kind-up.sh`](https://github.com/linuxdweller/mcp-gw/blob/main/hack/kind-up.sh) and [`testbed/`](https://github.com/linuxdweller/mcp-gw/tree/main/testbed) run the gateway locally against mock MCP servers ([`testbed/mock/mock_mcp.py`](https://github.com/linuxdweller/mcp-gw/blob/main/testbed/mock/mock_mcp.py), services `mock-k8s` and `mock-grafana` in namespace `testbed`) and the mock auth server.

[`tests/test_gateway.py`](https://github.com/linuxdweller/mcp-gw/blob/main/tests/test_gateway.py) gets its RS256 tokens from the mock auth server, with the same claim shape as Kubernetes ServiceAccount tokens. It checks that each agent sees exactly its tools, and that the wrong audience, an expired token, an unknown issuer and an unreachable OPA are all rejected.

[`GATEWAYS=agentgateway hack/test.sh`](https://github.com/linuxdweller/mcp-gw/blob/main/hack/test.sh) runs the whole suite.

## Next Steps

In [part 4](/en/posts/mcp-gw-part-4) we will build the same thing with LiteLLM and compare the two.
