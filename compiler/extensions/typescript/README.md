# Zserio TypeScript generator

The experimental `-typescript` extension generates ES modules for the
[Zserio binary format](../../../doc/ZserioEncodingGuide.md). It uses the existing compiler's checked schema,
not a separate parser. The `@zserio/runtime` package uses `Uint8Array` and has no runtime dependencies.
Neither the generator nor the package needs to be published to use them.

## Build

From the repository root with a JDK, Ant, Node.js 20 or newer and npm:

```sh
ant install
ant -f compiler/extensions/typescript install
ant zserio_bundle.install
npm ci --prefix compiler/extensions/typescript/runtime
npm run build --prefix compiler/extensions/typescript/runtime
```

Alternatively, `scripts/build.sh typescript typescript_rt zserio` builds the compiler, tests the runtime
and writes an npm tarball under `distr/runtime_libs/typescript`. These packages are opt-in.

## Quick start

In an ES module project (`"type": "module"` in `package.json`), install the built runtime with
`npm install <path-to-zserio>/compiler/extensions/typescript/runtime` or install its tarball.
Use TypeScript 5.4 or newer with `target: "ES2022"` and `module: "NodeNext"`.

Save this schema as `tutorial.zs`:

```zs
package tutorial;

enum uint8 Role
{
    DEVELOPER,
    TEAM_LEAD,
    CTO
};

struct Employee
{
    uint8 age;
    string name;
    uint16 salary;
    Role role;
};
```

Generate the bindings with `java -jar <path-to-zserio>/distr/zserio.jar -typescript src/generated tutorial.zs`.
Each package gets an `index.ts` in its package directory. The same name denotes the TypeScript data
interface and the codec for that interface. For example, in `src/main.ts`:

```ts
import { deserialize, serialize } from "@zserio/runtime";
import { Employee, Role } from "./generated/tutorial/index.js";

const employee: Employee = { age: 32, name: "Joe Smith", salary: 5000, role: Role.DEVELOPER };
const bits = serialize(Employee, employee);
console.log(bits.bitSize, bits.buffer); // 112 bits, 14 bytes
const decoded = deserialize(Employee, bits);
console.log(decoded.name); // Joe Smith
```

`serialize` returns a `BitBuffer` to preserve the exact number of significant bits. `deserialize` also
accepts a `Uint8Array`; all bits then count, including any trailing padding. For parameterized types,
pass the parameters in declaration order after the value or buffer. To read or write part of a stream,
use the generated codec's `read(reader, ...parameters)` or `write(writer, value, ...parameters)` with
`BitStreamReader` or `BitStreamWriter`. `-withoutWriterCode` produces read-only compound codecs.

When an argument is itself a parameterized object, its generated `TypeName$Parameter` interface includes a
`$parameters` property alongside its data, e.g. `{ value: 16, $parameters: { length: 2 } }`. Generated
code supplies this property automatically for nested calls. Parameters are not additional wire fields.

For untrusted inputs, `BitStreamReader` tracks array allocations and compound depth. The default
array budget is the larger of 64 MiB and 1024 times the input byte length, charging 24 bytes per
element. The default maximum depth is 256. Pass `{ memoryLimit, maxDepth }` as the reader's second
argument to customize these limits.

## Type mapping

| Schema type | TypeScript |
| --- | --- |
| Integers and bit fields through 32 bits, `varint16/32`, `varuint16/32`, `varsize` | `number` |
| Wider integers and bit fields, `varint64`, `varuint64`, `varint`, `varuint` | `bigint` |
| `float16`, `float32`, `float64` | `number` |
| `bool`, `string` | `boolean`, `string` |
| `bytes`, `extern` | `Uint8Array`, `BitBuffer` |
| Enum, bitmask | Named constants using the underlying integer type |
| Array | `T[]`, including packed arrays |
| Structure, choice, union | Plain object with schema field names |

The **maximum** width inferred by the compiler determines the type of a dynamic bit field. A field
that can be 64 bits uses `bigint` even when its width for a particular object is 8 bits.

Omit an unset automatic optional field. A conditional field is encoded only when its condition holds.
Use exactly one selected property for a union or a non-empty choice branch, and `{}` for an empty branch.
For offset fields, supply writable placeholders (e.g. `0` or an array of zeros of the correct length).
`serialize` fills in offsets and missing schema defaults on the object; direct stream writes and reads
check the offsets. Extended fields that are not present are omitted. For an extended automatic optional,
use an explicit `undefined` to encode a present extension with a cleared presence flag.

The target focuses on binary codecs. It does not generate JSON, runtime reflection, SQL, service or
pub/sub APIs. Schema functions used in wire expressions are not methods on the plain data objects.
The generator rejects equality tests on compounds, `bytes` or `extern` values and conditionals selecting
between arrays of parameterized objects. Floating-point expressions use JavaScript `number` precision.

## Testing

Build the compiler with the extension first. Initialize the shared fixtures from the repository root with
`git submodule update --init test/data`. Then run from `compiler/extensions/typescript/runtime`:

```sh
npm ci
npm test
npm run test:integration
```

The first suite checks the streams and packing primitives. The integration suite generates real bindings,
type-checks them with a strict TypeScript consumer and tests the results against the same binary fixtures
used by the other languages.
