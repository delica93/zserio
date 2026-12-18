import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve("../../../..");
const jar = join(root, "distr", "zserio.jar");
const schemas = join(root, "test", "data", "language");
if (!existsSync(jar)) {
    throw new Error("Build the zserio bundle with the TypeScript extension before running integration tests");
}
if (!existsSync(schemas)) {
    throw new Error("Initialize the test/data submodule before running integration tests");
}

for (const suite of [
    "alignment", "array_types", "bitmask_types", "builtin_types", "choice_types", "constants",
    "constraints", "default_values", "enumeration_types", "expressions", "extended_members", "functions",
    "identifiers", "indexed_offsets", "literals", "member_access", "offsets", "optional_members", "packages",
    "parameterized_types", "structure_types", "subtypes", "templates", "union_types",
]) {
    execFileSync("java", [
        "-jar", jar, "-ignoreTimestamps", "-src", join(schemas, suite, "zs"),
        "-typescript", "integration/generated", `${suite}.zs`,
    ], { stdio: "inherit" });
}

execFileSync("java", [
    "-jar", jar, "-src", join(schemas, "subtypes", "zs"), "-setTopLevelPackage", "read_only",
    "-withoutWriterCode", "-typescript", "integration/generated", "subtypes/subtype_imported.zs",
], { stdio: "inherit" });
