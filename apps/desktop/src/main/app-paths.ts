import path from "node:path";

/** SlapGene intentionally uses a fresh root rather than OpenGene's profile. */
export function slapGeneUserDataPath(appDataPath: string): string {
  return path.join(appDataPath, "SlapGene");
}

export function slapGeneSessionDataPath(userDataPath: string): string {
  return path.join(userDataPath, "Session Data");
}
