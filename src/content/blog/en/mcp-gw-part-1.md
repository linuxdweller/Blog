---
title: "MCP At Scale: Connecting Thousands Of Agents To Vital Systems (Part 1)"
date: "2026-12-27"
series: { name: "MCP At Scale: Connecting Thousands Of Agents To Vital Systems", slug: "mcp-at-scale", order: 1 }
tag: { displayName: "K8s", uriName: "k8s" }
description: "Connecting thousands of agents to vital systems via MCP is pretty simple (not)"
---

**This series is about comparing LiteLLM and Agentgateway as centralized MCP gateways.**

We take a list of requirements and compare how well Agentgateway and LiteLLM can handle them.

All the code behind this series lives in [linuxdweller/mcp-gw](https://github.com/linuxdweller/mcp-gw), if you'd rather just read that.

Our goal is to supply thousands of agents with the right set of MCP tools they each need in a scalable way.

Tool access per agent is defined in a single place at the gateway. It is managed by the platform
team and not the agent owners.

## The Problem

Did you wake up one day, go to work, and see you have 5 agents just chilling, helping you write PRs and answer questions your teammates ask you? Imagine the answer is yes (it is December 2026, so I guess the answer is closer to a yes than no).

Imagine that at the company you work at, there are tens/hundreds/thousands software engineers like you. They
each have 5-10 agents.

Together, y'all have at minimum thousands of agents.

You notice though that all of these agents are missing crucial capabilities to truly replace you. The agents can not access:

1. AWS accounts, not even with a read-only access.
2. Kubernetes clusters, not even the ones hosting their deployments.
3. Logs, metrics and traces.
4. Whatever other useful internal systems.

**Well, it turns out that MCP, a 2 year old protocol, can help with that.**

## MCP To The Rescue

If we were to connect every agent to a set of MCP tools with access to all the company's systems, it would
really help it perform well.

With the right tools, an agent can truly become the ultimate assistant every developer needs.

## What We Actually Need

To achieve the goal of supplying each agent with just the right tools it needs, we need:

1. A centralized MCP server which exposes tools to interact with all the company's systems (K8s, AWS, OTel metrics/logs/traces).
2. An OPA policy describing the tools each agent gets.
3. Connect each agent to this centralized MCP server.

A neat way to do all of this is to use a single MCP gateway to proxy traffic to downstream MCP servers for each system (K8s, AWS, etc.).

The gateway then decides which tools are exposed to which client (agent) based on an OPA policy.

The full request path would look something like this:

<picture>
  <source media="(max-width: 640px)" srcset="/mcp-gw-request-flow-mobile.svg">
  <img src="/mcp-gw-request-flow.svg" alt="Request flow: an agent sends an MCP request with a bearer JWT to the MCP gateway, which verifies the token via JWKS, asks OPA for the allowed tools based on the JWT claims, filters tools/list and authorizes tools/call, calls the upstream MCP server with a backend credential, and returns the result to the agent.">
</picture>

## Which MCP Gateway Do We Choose

MIT, Apache 2.0, or an equivalent license is a must.

It makes sense to choose an Envoy-compatible MCP gateway as the OPA project has an [official Envoy plugin for External Authorization](https://github.com/open-policy-agent/opa-envoy-plugin).

**[Agentgateway](https://agentgateway.dev/)** is the largest Envoy-compatible gateway.
It is under the Linux Foundation, which is a huge plus.

**[LiteLLM](https://www.litellm.ai/)** on the other hand (not Envoy-based and not owned by a neutral foundation) has cool cutting edge features like [request/response masking (Presidio)](https://docs.litellm.ai/docs/proxy/guardrails/pii_masking_v2), built in integration with [external guardrail services (Lakera)](https://docs.litellm.ai/docs/proxy/guardrails/lakera_ai) and [trust-chain policies for tool calls](https://docs.litellm.ai/docs/proxy/tool_policies).

In this series, we will create two different solutions using both Agentgateway and LiteLLM. Then, we will evaluate the pros and cons of each final solution.

## Which Downstream MCP Servers We Proxy

For simplicity, this guide will focus on proxying two MCP servers running on the ops cluster - [K8s MCP](https://github.com/containers/kubernetes-mcp-server) and [Grafana MCP](https://github.com/grafana/mcp-grafana).

In practice, every downstream MCP can be proxied in a similar way.

## Connecting Agents To The MCP Gateway

Agents will connect to the MCP gateway with JWTs signed by an external auth service which exposes a JWKS endpoint. The JWTs have the shape of Kubernetes ServiceAccount tokens, so each agent is identified by its namespace and ServiceAccount name.

The gateway will verify the JWT's `aud` and `issuer` using the keys exposed by the JWKS endpoint.

Then, an OPA policy which maps claims to available tools will decide which tools each agent gets.

## Next Steps

Check out [part 2](/en/posts/mcp-gw-part-2) for the policy model shared by both solutions. [Part 3](/en/posts/mcp-gw-part-3) covers the Agentgateway-based solution. For the LiteLLM-based solution, check out [part 4](/en/posts/mcp-gw-part-4).
