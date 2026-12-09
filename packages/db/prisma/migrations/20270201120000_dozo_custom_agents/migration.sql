-- Additive: the previous release never reads this table. It belongs to the fork: no model in
-- schema.prisma; packages/adapters/src/cli-models/acp/dozo-custom-agents.ts reads and writes it
-- with SQL. The ACP agents a person added themselves, on a server that runs on their own computer
-- and serves only them: unlike dozo_agent_modes this names a program and its arguments, which the
-- server checks when saving and again at each start, and starts as that person, never through a
-- shell. Only the names of the environment variables it gets are kept, never their values.
-- Changing the program drops the person's connection to it. The person's own, not tenant data, so
-- no row-level policy applies.
CREATE TABLE "dozo_custom_agents" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL CHECK (char_length("name") BETWEEN 1 AND 40),
  "command" TEXT NOT NULL CHECK (char_length("command") BETWEEN 1 AND 512),
  "args" TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality("args") <= 32),
  "envNames" TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality("envNames") <= 16),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "dozo_custom_agents_userId_idx" ON "dozo_custom_agents"("userId");
