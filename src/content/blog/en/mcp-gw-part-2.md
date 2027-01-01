---
title: "MCP At Scale: Connecting Thousands Of Agents To Vital Systems (Part 2)"
date: "2026-12-28"
series: { name: "MCP At Scale: Connecting Thousands Of Agents To Vital Systems", slug: "mcp-at-scale", order: 2 }
tag: { displayName: "K8s", uriName: "k8s" }
description: "An OPA policy model which maps agent JWT claims to MCP tool packages"
---

**This series is about comparing LiteLLM and Agentgateway as centralized MCP gateways.**

We take a list of requirements and compare how well Agentgateway and LiteLLM can handle them.

This is part 2 of the series. It covers the [OPA](https://www.openpolicyagent.org/) policy model shared by both gateways, which decides
which MCP tools each agent gets.
Check out [part 1](/en/posts/mcp-gw-part-1) for the full list of requirements and decisions made.

All the code behind this series lives in [linuxdweller/mcp-gw](https://github.com/linuxdweller/mcp-gw), if you'd rather just read that.

## Policy Model

[`opa/packages.yaml`](https://github.com/linuxdweller/mcp-gw/blob/main/opa/packages.yaml) defines tool packages and their bindings to specific agents:

```yaml
packages:
  k8s-read:
    tools:
      - k8s/api_resources_list
      - k8s/configuration_contexts_list
      - k8s/events_list
      - k8s/namespaces_list
      - k8s/nodes_log
      - k8s/nodes_stats_summary
      - k8s/nodes_top
      - k8s/pods_get
      - k8s/pods_list
      - k8s/pods_list_in_namespace
      - k8s/pods_log
      - k8s/pods_top
      - k8s/resources_get
      - k8s/resources_list
  grafana-read:
    tools:
      - grafana/check_datasources_health
      - grafana/describe_sql_table
      - grafana/get_datasource
      - grafana/list_datasources
      - grafana/list_prometheus_label_names
      - grafana/list_prometheus_label_values
      - grafana/list_prometheus_metric_metadata
      - grafana/list_prometheus_metric_names
      - grafana/list_sql_databases
      - grafana/list_sql_tables
      - grafana/query_prometheus
      - grafana/query_prometheus_histogram
      - grafana/search_dashboards
      - grafana/search_folders
  grafana-sql:
    includes:
      - grafana-read
    tools:
      - grafana/query_sql
  k8s-admin:
    includes:
      - k8s-read
    tools:
      - k8s/pods_delete
  observer:
    includes:
      - k8s-read
      - grafana-read
```

Packages can be composed from other packages with `includes`. In the above example, the `k8s-admin` package includes the tools `k8s-read` has and also the `k8s/pods_delete` tool, as illustrated below:

<picture>
  <source media="(max-width: 640px)" srcset="/mcp-gw-package-composition-mobile.svg">
  <img src="/mcp-gw-package-composition.svg" alt="Package composition: observer includes k8s-read and grafana-read, k8s-admin includes k8s-read and adds k8s/pods_delete, grafana-sql includes grafana-read and adds grafana/query_sql.">
</picture>

[`opa/packages.yaml`](https://github.com/linuxdweller/mcp-gw/blob/main/opa/packages.yaml) also contains bindings from tool packages to specific agents:

```yaml
bindings:
  - name: smoke
    match:
      namespace: evals
      agent: smoke
    packages:
      - observer
  - name: eval-agent
    match:
      namespace: evals
      agent: eval-agent
    packages:
      - k8s-read
  - name: gitops-reviewer
    match:
      namespace: reviewers
      agent: gitops-reviewer
    packages:
      - grafana-read
  - name: cluster-admin
    match:
      namespace: cluster-admin
      agent: cluster-admin
    packages:
      - k8s-admin
```

We bind based on the _agent name_ and _K8s namespace_ claims on each agent's JWT to make each binding unique:

| Binding           | namespace     | agent           | package      |
| ----------------- | ------------- | --------------- | ------------ |
| `smoke`           | evals         | smoke           | observer     |
| `eval-agent`      | evals         | eval-agent      | k8s-read     |
| `gitops-reviewer` | reviewers     | gitops-reviewer | grafana-read |
| `cluster-admin`   | cluster-admin | cluster-admin   | k8s-admin    |

[authz.rego](https://github.com/linuxdweller/mcp-gw/blob/main/opa/authz.rego) enforces the binding via the following OPA policy. Given a JWT's claims and [`opa/packages.yaml`](https://github.com/linuxdweller/mcp-gw/blob/main/opa/packages.yaml), it returns a list of allowed tools:

```rego
package opa.authz

claims := input.attributes.metadataContext.filterMetadata["envoy.filters.http.jwt_authn"].jwt_payload

identity := {
	"namespace": object.get(claims, ["kubernetes.io", "namespace"], ""),
	"agent": agent,
	"serviceaccount": sa,
	"sub": object.get(claims, "sub", ""),
	"iss": object.get(claims, "iss", ""),
} if {
	sa := object.get(claims, ["kubernetes.io", "serviceaccount", "name"], "")
	agent := trim_prefix(sa, "agent-")
}

_matches(m) if {
	every k, v in m {
		_one_of(identity[k], v)
	}
}

_one_of(actual, expected) if {
	is_array(expected)
	actual in expected
}

_one_of(actual, expected) if {
	is_string(expected)
	actual == expected
}

matched_bindings contains b if {
	some b in data.bindings
	count(b.match) > 0
	_matches(b.match)
}

granted_packages contains p if {
	some b in matched_bindings
	some p in b.packages
}

package_graph[name] := object.get(pkg, "includes", []) if {
	some name, pkg in data.packages
}

resolved_packages := {p |
	some p in graph.reachable(package_graph, granted_packages)
	p in object.keys(data.packages)
}

allowed_tools := {t |
	some p in resolved_packages
	some t in object.get(data.packages[p], "tools", [])
}

default result := {"allowed": false, "http_status": 403, "body": "no tool packages for this identity"}

result := {
	"allowed": true,
	"headers": {
		"x-tool-packages": concat(",", sort(resolved_packages)),
		"x-allowed-tools": concat(",", sort(allowed_tools)),
	},
} if {
	count(resolved_packages) > 0
}
```

The policy has unit tests in [`opa/authz_test.rego`](https://github.com/linuxdweller/mcp-gw/blob/main/opa/authz_test.rego).

## Next Steps

In [part 3](/en/posts/mcp-gw-part-3) we will use this policy in an Agentgateway-based MCP gateway, and in [part 4](/en/posts/mcp-gw-part-4) in a LiteLLM-based one.
