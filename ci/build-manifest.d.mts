/**
 * ci/build-manifest.mjs 的 TypeScript 类型声明（供 src/__tests__ 直接 import 纯函数）。
 * 仅描述公开 API，不引入任何运行时依赖。
 */

export interface PlatformEntry {
  signature: string;
  url: string;
}

export interface UpdaterManifest {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, PlatformEntry>;
}

export interface PublishDecision {
  publish: boolean;
  reason: string;
  missing: string[];
}

export declare const DEFAULT_PLATFORMS: readonly string[];

export declare function parseExpectedPlatforms(value?: string | string[] | undefined): string[];

export declare function parseSemver(input: string): { core: number[]; pre: string[] } | null;

export declare function compareSemver(a: string, b: string): number;

export declare function missingPlatforms(
  platforms: Record<string, unknown> | null | undefined,
  expected?: string[],
): string[];

export declare function isComplete(
  platforms: Record<string, unknown> | null | undefined,
  expected?: string[],
): boolean;

export declare function evaluatePublish(options: {
  candidate: UpdaterManifest | null;
  current: UpdaterManifest | null;
  expectedPlatforms?: string[];
  tag?: string;
}): PublishDecision;

export declare function assembleManifest(options: {
  sigDir: string;
  tag: string;
  urlMode: "cnb" | "github";
  repoSlug?: string;
}): UpdaterManifest;
