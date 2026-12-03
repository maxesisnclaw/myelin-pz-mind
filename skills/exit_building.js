export const SKILL_META = {
  name: "exit_building",
  description:
    "Descend stairs from any floor to an exterior exit, check outdoor standing zombie count within 6 tiles before opening (stops indoors to report if crowded unless force=true), then exit and verify isOutside===true.",
  params: {
    force: "exit even when outdoor zombies >= maxOutdoorZombies (default false)",
    maxOutdoorZombies: "abort indoors if outdoor standing zombies within checkRadius >= this (default 2)",
    checkRadius: "outdoor check radius in tiles around the exterior door (default 6)",
  },
};

export function* run(params, ctx) {
  const opts = params || {};
  const result = yield* lib.exitBuildingFlow(ctx, {
    force: opts.force === true,
    maxOutdoorZombies: lib.numOf(opts.maxOutdoorZombies, 2),
    checkRadius: lib.numOf(opts.checkRadius, 6),
  });
  return ctx.done(result.summary);
}
