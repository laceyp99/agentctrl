import { PUBLIC_COMMANDS, type PublicCommand } from "./core/contract.js";
import { AgentctrlError } from "./core/errors.js";

export interface CommandRequest {
  readonly command: PublicCommand;
  readonly arguments: readonly string[];
  readonly options: Readonly<Record<string, string | boolean>>;
}

export type CommandHandler = (request: CommandRequest) => Promise<unknown>;

export class CommandDispatcher {
  readonly #handlers = new Map<PublicCommand, CommandHandler>();

  register(command: PublicCommand, handler: CommandHandler): void {
    if (this.#handlers.has(command)) {
      throw new AgentctrlError("CONFIGURATION", `Command '${command}' is already registered.`);
    }
    this.#handlers.set(command, handler);
  }

  async dispatch(request: CommandRequest): Promise<unknown> {
    const handler = this.#handlers.get(request.command);
    if (!handler) throw new AgentctrlError("UNSUPPORTED", `Command '${request.command}' is not available.`);
    return handler(request);
  }
}

export function parseCommandLine(values: readonly string[]): CommandRequest {
  const [candidate, ...rest] = values;
  if (!candidate || !(PUBLIC_COMMANDS as readonly string[]).includes(candidate)) {
    throw new AgentctrlError("INVALID_ARGUMENT", candidate
      ? `Unknown command '${candidate}'.`
      : "A command is required.", { commands: PUBLIC_COMMANDS });
  }
  const positional: string[] = [];
  const options: Record<string, string | boolean> = {};
  for (let index = 0; index < rest.length; index += 1) {
    const value = rest[index];
    if (!value) continue;
    if (!value.startsWith("--")) {
      positional.push(value);
      continue;
    }
    const separator = value.indexOf("=");
    if (separator > 2) {
      options[value.slice(2, separator)] = value.slice(separator + 1);
      continue;
    }
    const name = value.slice(2);
    const next = rest[index + 1];
    if (next && !next.startsWith("--")) {
      options[name] = next;
      index += 1;
    } else {
      options[name] = true;
    }
  }
  return { command: candidate as PublicCommand, arguments: positional, options };
}
