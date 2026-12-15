import { describe, expect, it } from 'vitest';

import openapi from '../../openapi.json';

import { LIGHTING_STATES } from './lighting';

describe('lighting states', () => {
  it('match the backend enum in the OpenAPI contract, in order', () => {
    const schema = openapi.components.schemas.SimulationIn.properties.lighting.anyOf[0] as {
      enum?: string[];
    };
    expect(LIGHTING_STATES.map((s) => s.id)).toEqual(schema.enum);
  });
});
