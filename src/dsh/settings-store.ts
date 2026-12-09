import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_GENUI_SETTINGS,
  normalizeSettings,
  type GenUiSettings,
} from "../../shared/settings";

export function resolveDshHome(): string {
  const envHome = process.env.DSH_HOME?.trim();
  return envHome ? path.resolve(envHome) : path.join(os.homedir(), ".dsh");
}

export function defaultSettingsPath(): string {
  return path.join(resolveDshHome(), "genui", "settings.json");
}

export class SettingsStore {
  private current: GenUiSettings;
  private readonly filePath: string;

  constructor(initial?: Partial<GenUiSettings> | unknown, filePath = defaultSettingsPath()) {
    this.filePath = filePath;
    const base = normalizeSettings(initial);
    const persisted = this.loadFromDisk();
    this.current = persisted ? normalizeSettings({ ...base, ...persisted }) : base;
  }

  read(): GenUiSettings {
    return this.current;
  }

  applyConfig(config: unknown): GenUiSettings {
    const persisted = this.loadFromDisk();
    this.current = normalizeSettings({
      ...DEFAULT_GENUI_SETTINGS,
      ...(config && typeof config === "object" ? config : {}),
      ...(persisted ?? {}),
    });
    return this.current;
  }

  save(patch: unknown): GenUiSettings {
    const merged = normalizeSettings({
      ...this.current,
      ...(patch && typeof patch === "object" ? patch : {}),
    });
    this.current = merged;
    this.writeToDisk(merged);
    return merged;
  }

  private loadFromDisk(): Partial<GenUiSettings> | null {
    try {
      if (!existsSync(this.filePath)) return null;
      const raw = readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as Partial<GenUiSettings>) : null;
    } catch {
      return null;
    }
  }

  private writeToDisk(settings: GenUiSettings): void {
    const dir = path.dirname(this.filePath);
    mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
    renameSync(tmp, this.filePath);
  }
}
