export const matterNodePlugin = {
  name: "matter-node-runtime",
  setup(build) {
    // Matter.js 0.18 dynamically imports this adapter only on Bun. Preserve that boundary in Node bundles.
    build.onResolve({ filter: /^\.\/platform\/BunSqlite\.js$/ }, args =>
      args.kind === "dynamic-import" && args.importer.replaceAll("\\", "/").endsWith("/@matter/nodejs/dist/esm/storage/sqlite/SqlitePlatform.js")
        ? { path: args.path, external: true } : undefined);
  },
};
