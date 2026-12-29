// `bun run typecheck` and `bun run lint` use Bun 1.5's built-in `bun check` and `bun lint`.
// Bun before 1.5.0 lacks `bun check --no-script` / `bun lint --no-script`, so fail fast with a clear message.
const MIN_VERSION = "1.5.0";

if (!Bun.semver.satisfies(Bun.version, `>=${MIN_VERSION}`)) {
  console.error(
    `error: type checking needs Bun ${MIN_VERSION} or later, found ${Bun.version}. Run \`bun upgrade\`.`,
  );
  process.exit(1);
}
