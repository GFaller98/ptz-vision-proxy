import type { Catalog, CatalogModel, DetectCandidate, Driver } from '@/api/types';
import type { ComboboxOption } from '@/components/ui/combobox';

import { ConfidenceBadge, StatusBadge } from './badges';
import { modelLabel, uncataloguedDrivers } from './camera-form';

function keywordsFor(model: CatalogModel): string {
  return [...model.brand_aliases, ...model.model_aliases, model.driver, model.vendor].join(' ');
}

/**
 * Options for the model picker: detected candidates first, then one group per vendor in catalog order, then
 * drivers without a catalog entry (the simulator, only when the server allows it), then the generic entry.
 */
export function buildModelOptions({
  catalog,
  drivers,
  candidates = [],
  simulationEnabled,
}: {
  catalog: Catalog | undefined;
  drivers: Driver[] | undefined;
  candidates?: DetectCandidate[];
  simulationEnabled: boolean;
}): ComboboxOption[] {
  const driverLabel = (id: string) => drivers?.find((d) => d.id === id)?.label ?? id;
  const byId = new Map(catalog?.models.map((m) => [m.id, m]));
  const detected = new Set<string>();
  const options: ComboboxOption[] = [];

  for (const candidate of candidates) {
    const model = byId.get(candidate.catalog_id);
    if (!model || detected.has(model.id)) continue;
    detected.add(model.id);
    options.push({
      value: model.id,
      label: modelLabel(model),
      keywords: keywordsFor(model),
      description: model.status === 'fallback' ? 'Generic ONVIF driver' : driverLabel(model.driver),
      group: 'Detected',
      badge: <ConfidenceBadge confidence={candidate.confidence} />,
    });
  }

  const regular = catalog?.models.filter((m) => !detected.has(m.id)) ?? [];
  for (const model of regular.filter((m) => m.status !== 'fallback')) {
    options.push({
      value: model.id,
      label: modelLabel(model),
      keywords: keywordsFor(model),
      description: driverLabel(model.driver),
      group: model.vendor,
      badge: <StatusBadge status={model.status} />,
    });
  }

  for (const driver of uncataloguedDrivers(catalog, drivers)) {
    if (driver.simulated && !simulationEnabled) continue;
    options.push({
      value: driver.id,
      label: driver.label,
      keywords: `${driver.id} ${driver.vendor} ${driver.model} ${driver.simulated ? 'simulator demo test' : ''}`,
      description: driver.simulated ? 'No hardware needed' : 'Not in the camera catalog yet',
      group: driver.simulated ? 'Built-in' : driver.vendor,
    });
  }

  for (const model of regular.filter((m) => m.status === 'fallback')) {
    options.push({
      value: model.id,
      label: modelLabel(model),
      keywords: keywordsFor(model),
      description: 'Generic ONVIF driver',
      group: 'Other',
      badge: <StatusBadge status={model.status} />,
    });
  }
  return options;
}
