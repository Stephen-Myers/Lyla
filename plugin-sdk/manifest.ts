import { z } from 'zod';

/** Bumped when the plugin contract changes incompatibly. */
export const PLUGIN_API_VERSION = 1;

export const pluginManifestSchema = z.object({
  /** Lowercase id; also the install folder name. */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,48}$/, 'id must be lowercase letters, digits, and dashes'),
  name: z.string().min(1).max(80),
  version: z.string().regex(/^\d+\.\d+\.\d+([-+][\w.-]+)?$/, 'version must be semver'),
  description: z.string().max(500).default(''),
  author: z.string().max(120).optional(),
  homepage: z.string().url().optional(),
  /** Plugin API version the plugin was built for. Must equal PLUGIN_API_VERSION. */
  lylaApi: z.number().int().positive(),
  main: z
    .string()
    .regex(/^[\w-]+\.m?js$/, 'main must be a .js file in the plugin folder')
    .default('main.js'),
  renderer: z
    .string()
    .regex(/^[\w-]+\.m?js$/, 'renderer must be a .js file in the plugin folder')
    .optional(),
});

export type PluginManifest = z.infer<typeof pluginManifestSchema>;
