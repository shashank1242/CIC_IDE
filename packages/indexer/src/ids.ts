import crypto from 'node:crypto';

/**
 * Stable snippet id: depends only on language, file and qualified name (plus an
 * ordinal for duplicates), so editing a snippet's body keeps its identity.
 */
export function snippetId(lang: string, path: string, qualifiedName: string): string {
  return crypto.createHash('sha1').update(`${lang}\0${path}\0${qualifiedName}`).digest('hex').slice(0, 16);
}

/** Hands out `name`, `name#2`, `name#3`… so qualified names are unique per file. */
export class UniqueNames {
  private readonly seen = new Map<string, number>();

  take(name: string): string {
    const n = (this.seen.get(name) ?? 0) + 1;
    this.seen.set(name, n);
    return n === 1 ? name : `${name}#${n}`;
  }
}

export function isTestPath(path: string): boolean {
  const p = path.toLowerCase();
  return (
    /(^|\/)(tests?|__tests__|specs?|testing)\//.test(p) ||
    /[._-](test|spec)s?\.[^./]+$/.test(p) ||
    /(^|\/)test_[^/]+\.py$/.test(p) ||
    /_test\.go$/.test(p) ||
    // JVM/.NET convention is CamelCase: FooTest.java, but not latest.java
    /[a-z0-9]Tests?\.(java|cs|kt|swift|scala|groovy)$/.test(path)
  );
}
