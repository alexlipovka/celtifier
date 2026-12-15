import { join } from "node:path";

interface PackageInfo {
  readonly name: string;
  readonly version: string;
  readonly license?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
}

const readPackage = (folder: string): Promise<PackageInfo> => Bun.file(join(folder, "package.json")).json();

/** License texts of every package the app depends on, directly or not. Throws if one ships no license. */
export async function thirdPartyNotices(root: string): Promise<string> {
  const names = new Set(Object.keys((await readPackage(root)).dependencies ?? {}));
  const notices = new Map<string, string>();
  // A Set also visits the names added while it is being looped over.
  for (const name of names) {
    const folder = join(root, "node_modules", name);
    const info = await readPackage(folder);
    Object.keys(info.dependencies ?? {}).forEach((dependency) => names.add(dependency));
    const text = await Bun.file(join(folder, "LICENSE")).text();
    notices.set(name, `${name} ${info.version} (${info.license ?? "see below"})\n\n${text.trim()}\n`);
  }
  const sorted = [...notices.keys()].sort().map((name) => notices.get(name)!);
  return ["Celtifier includes the following third-party software.\n", ...sorted].join(`\n${"-".repeat(72)}\n\n`);
}
