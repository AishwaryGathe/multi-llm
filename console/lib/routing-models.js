import { chatModels, eligibleNvidiaModels } from "./model-pool.js";
import { providers } from "./provider-config.js";
import { providerOrder } from "./provider-order.js";

export const routingModels = Object.entries(providers).flatMap(([provider, config]) => {
  const models = provider === "nvidia" ? chatModels.map(({ id }) => id) : config.models;
  return models.map((model) => ({
    provider,
    model,
    label: config.name + " · " + (provider === "gemma" || provider === "inception" ? config.subtitle : model),
  }));
});

export const routingModelId = ({ provider, model }) => provider + ":" + model;

export function workspaceRouting(settings, selection) {
  const pinned = selection && selection.provider !== "auto";
  const preferred = pinned ? selection.provider : settings.preferred;
  return providerOrder(preferred, !pinned && settings.fallback).map((provider) => ({
    provider,
    settings,
    model: selection?.provider === provider ? selection.model || undefined : undefined,
  }));
}

export function modelsForRoute({ provider, model, settings }) {
  if (model) return [model];
  return provider === "nvidia" ? eligibleNvidiaModels(settings) : providers[provider].models;
}

export function routeDeployments(routes) {
  return routes.flatMap((route) =>
    modelsForRoute(route).map((model) => ({ provider: route.provider, model })));
}

export function matchesRoutingModel(id, deployment) {
  return id === deployment.model || id === routingModelId(deployment);
}
