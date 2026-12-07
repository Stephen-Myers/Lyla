import { z } from 'zod';
import type { PermissionAction } from '../core/permissions';

export const toolPermissionSchema = z.enum([
  'computer_control',
  'file_read',
  'file_modify',
  'app_install',
  'purchase',
  'system_destruction',
  'terminal',
  'web',
  'clipboard',
]);

export interface ToolContext {
  signal?: AbortSignal;
  /**
   * Ask the user. Without required, tools whose permission does not need
   * confirmation are auto-approved; required always asks.
   */
  confirm: (message: string, options?: { required?: boolean }) => Promise<boolean>;
}

export interface ToolResult {
  ok: boolean;
  output: string;
  data?: unknown;
  error?: string;
}

export interface ToolDefinition<TInput = unknown> {
  name: string;
  description: string;
  inputSchema: z.ZodType<TInput>;
  permission: PermissionAction;
  /** Short label for the activity feed, such as "Pausing the game AI". */
  activityLabel?: string;
  execute: (input: TInput, ctx: ToolContext) => Promise<ToolResult>;
}

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition<any>>();
  /** Schemas are built once, not on every model request. */
  private llmTools: ReturnType<ToolRegistry['toLlmTools']> | null = null;

  register<T>(tool: ToolDefinition<T>): void {
    this.tools.set(tool.name, tool as ToolDefinition<any>);
    this.llmTools = null;
  }

  unregister(name: string): void {
    if (this.tools.delete(name)) this.llmTools = null;
  }

  get(name: string): ToolDefinition<any> | undefined {
    return this.tools.get(name);
  }

  list(): ToolDefinition<any>[] {
    return [...this.tools.values()];
  }

  toLlmTools(): Array<{
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  }> {
    this.llmTools ??= this.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: zodToJsonSchema(tool.inputSchema),
    }));
    return this.llmTools;
  }
}

/**
 * Minimal Zod -> JSON Schema for tool parameters. Checks `_def.typeName`
 * rather than `instanceof`, because plugins bundle their own copy of zod.
 */
function zodToJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const def = (schema as { _def?: { typeName?: string } & Record<string, any> })._def ?? {};
  const description = schema.description;
  switch (def.typeName) {
    case 'ZodObject': {
      const shape = (typeof def.shape === 'function' ? def.shape() : {}) as Record<string, z.ZodTypeAny>;
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(shape)) {
        properties[key] = zodToJsonSchema(value);
        const kind = (value as { _def?: { typeName?: string } })._def?.typeName;
        if (kind !== 'ZodOptional' && kind !== 'ZodDefault') required.push(key);
      }
      return {
        type: 'object',
        properties,
        required: required.length ? required : undefined,
        additionalProperties: false,
      };
    }
    case 'ZodString':
      return { type: 'string', description };
    case 'ZodNumber':
      return { type: 'number', description };
    case 'ZodBoolean':
      return { type: 'boolean', description };
    case 'ZodOptional':
    case 'ZodDefault':
    case 'ZodNullable': {
      const inner = zodToJsonSchema(def.innerType);
      return description && !inner.description ? { ...inner, description } : inner;
    }
    case 'ZodEffects':
      return zodToJsonSchema(def.schema);
    case 'ZodEnum':
      return { type: 'string', enum: def.values, description };
    case 'ZodLiteral':
      return { type: typeof def.value, enum: [def.value], description };
    case 'ZodArray':
      return { type: 'array', items: zodToJsonSchema(def.type), description };
    default:
      return { type: 'object' };
  }
}
