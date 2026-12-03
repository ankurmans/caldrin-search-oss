import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

// The server-function handler hands anonymous request bodies to seroval's
// fromJSON before any authentication, so its loop bounds must hold. The
// package.json override pins a release that checks them.
const reactStart = createRequire(import.meta.url).resolve(
  "@tanstack/react-start/package.json",
);
const serverCore = createRequire(reactStart).resolve(
  "@tanstack/start-server-core/package.json",
);
const requireSeroval = createRequire(serverCore);
const dist = join(
  dirname(requireSeroval.resolve("seroval/package.json")),
  "dist",
);

type Seroval = {
  fromJSON: (source: unknown) => unknown;
  toJSON: (value: unknown) => unknown;
};

const payload = (node: object) => ({ t: node, f: 127, m: [] });
const HUGE = 4_294_967_295;

describe.each(["index.js", "index.cjs", "dev/index.js", "dev/index.cjs"])(
  "seroval %s",
  (build) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the dist file the runtime loads, which has no importable specifier
    const seroval = requireSeroval(join(dist, build)) as Seroval;

    it.each([
      ["an array whose items are not a list", { t: 9, a: { length: 1e7 } }],
      ["a sequence ending past its items", { t: 35, a: [], s: -1, l: HUGE }],
    ])("refuses %s", (_, node) => {
      expect(() =>
        seroval.fromJSON(payload({ i: 0, o: 0, ...node })),
      ).toThrow();
    });

    it("round-trips ordinary values", () => {
      const value = {
        list: [1, "two", [null], new Set([3]), new Map([["k", 4]])],
        // oxlint-disable-next-line no-sparse-arrays -- holes must survive
        holes: [1, , 3],
      };
      expect(seroval.fromJSON(seroval.toJSON(value))).toEqual(value);
    });
  },
);
