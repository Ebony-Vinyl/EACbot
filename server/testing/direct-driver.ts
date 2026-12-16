import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compatibleInstance, directGuard } from "../drivers/direct-compat.ts";
import { OpenAICompatDriver } from "../drivers/openai-compat.ts";
export {
  loadLocalMiniMaxConfig,
  decodeMinimaxConfig,
} from "../drivers/mmx-source.ts";

function fixture(driver: string) {
  let directory: string;
  function resolve(config: unknown, environment: Record<string, string> = {}) {
    directory ??= mkdtempSync(join(tmpdir(), "eac-compat-"));
    const entry = { driver, config, environment };
    const value = compatibleInstance(entry, driver, directory);
    return {
      config: OpenAICompatDriver.decodeConfig(value.config),
      entry,
      value,
    };
  }
  return {
    ...OpenAICompatDriver,
    defaultConfig: () => resolve({}).config,
    decodeConfig: (config: unknown) => resolve(config).config,
    create(input: Parameters<typeof OpenAICompatDriver.create>[0]) {
      const { entry, value, config } = resolve(input.config, input.environment);
      return OpenAICompatDriver.create({
        ...input,
        environment: value.environment ?? {},
        config: { ...config, ...directGuard(driver, entry, value, directory) },
      });
    },
  };
}
export const GrokDriver = fixture("grok");
export const MistralDriver = fixture("mistral");
export const CerebrasDriver = fixture("cerebras");
export const GroqDriver = fixture("groq");
export const MetaDriver = fixture("meta");
export const GreenferenceDriver = fixture("greenference");
export const MinimaxDriver = fixture("minimax");
