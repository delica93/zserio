import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BitBuffer, deserialize, serialize } from "@zserio/runtime";

import { AutoOptionalMemberAlignment } from "./generated/alignment/auto_optional_member_alignment/index.js";
import { AutoArray } from "./generated/array_types/auto_array_empty_compounds/index.js";
import { PackedVariableArray, TestUnion } from "./generated/array_types/packed_variable_array_struct/index.js";
import { AllBuiltInTypes } from "./generated/builtin_types/all_builtin_types/index.js";
import { Container } from "./generated/builtin_types/bitfield_uint64_length/index.js";
import { EmptyChoice } from "./generated/choice_types/empty_choice/index.js";
import { TestChoice } from "./generated/choice_types/function_returning_literal_selector_choice/index.js";
import { UInt64ParamChoice } from "./generated/choice_types/uint64_param_choice/index.js";
import { BasicColor, StructureConstraints } from "./generated/constraints/structure_constraints/index.js";
import { StructureDefaultValues } from "./generated/default_values/structure_default_values/index.js";
import { CheckedDivision } from "./generated/expressions/checked_division/index.js";
import { LengthOfFunctions } from "./generated/expressions/lengthof_operator/index.js";
import { Extended, Original } from "./generated/extended_members/extended_unaligned_field/index.js";
import { BoolIndexedOffsetArray } from "./generated/indexed_offsets/bool_indexed_offset_array/index.js";
import { AutoArrayHolder } from "./generated/offsets/packed_auto_array_offset/index.js";
import { Employee, Title } from "./generated/optional_members/optional_array_recursion/index.js";
import { Block } from "./generated/optional_members/optional_recursion/index.js";
import { ParameterizedParamHolder } from "./generated/parameterized_types/parameterized_param/index.js";
import { SubtypeImported } from "./generated/read_only/subtypes/subtype_imported/index.js";
import { FullTemplateArgumentHolder } from "./generated/templates/expression_full_template_argument/index.js";
import { EmptyUnion } from "./generated/union_types/empty_union/index.js";

function fixture(suite: string, file: string): Uint8Array {
    return new Uint8Array(readFileSync(join("../../../../test/data/language", suite, "data", `${file}.blob`)));
}

test("recursive conditional fields match the shared employee blob in both directions", () => {
    const employee: Employee = {
        name: "Nico", salary: 2000, title: Title.TEAM_LEAD,
        teamMembers: [
            { name: "Mike", salary: 1000, title: Title.DEVELOPER },
            { name: "Luke", salary: 1800, title: Title.DEVELOPER },
        ],
    };
    const bytes = fixture("optional_members", "optional_array_recursion_team_lead");
    assert.deepEqual(serialize(Employee, employee).buffer, bytes);
    assert.deepEqual(deserialize(Employee, bytes), employee);
    assert.throws(() => deserialize(Employee, bytes.subarray(0, -1)));
});

test("all built-in types preserve the reference wire format and exact bit size", () => {
    const bytes = fixture("builtin_types", "all_builtin_types");
    const value = deserialize(AllBuiltInTypes, bytes);
    assert.equal(value.uint64Type, 0xffffffffffffffffn);
    assert.equal(value.varintType, 0x7fffffffffffffffn);
    assert.equal(value.float64Type, Number.MAX_VALUE);
    assert.equal(value.stringType, "TEST");
    assert.deepEqual(value.externType, new BitBuffer(Uint8Array.of(0xcd, 0xc0), 10));
    assert.deepEqual(value.bytesType, Uint8Array.of(1, 255));
    const encoded = serialize(AllBuiltInTypes, value);
    assert.equal(encoded.bitSize, 1173);
    assert.deepEqual(encoded.buffer, bytes);
});

test("dynamic 33-bit integers are not narrowed to JavaScript bitwise operands", () => {
    const value: Container = { length: 33n, unsignedBitField: 1n << 32n, signedBitField: 1n << 31n };
    const encoded = serialize(Container, value);
    assert.equal(encoded.bitSize, 130);
    assert.deepEqual(encoded.buffer, fixture("builtin_types", "bit_field_uint64_length"));
    assert.deepEqual(deserialize(Container, encoded), value);
    assert.throws(() => deserialize(Container, new BitBuffer(encoded.buffer, 129)));
});

test("a packed array of choices, unions, enums, optional fields and nested arrays matches unpacked data", () => {
    const bytes = fixture("array_types", "packed_variable_array_struct_25");
    const value = deserialize(PackedVariableArray, bytes);
    assert.equal(value.numElements, 25);
    assert.deepEqual(value.testPackedArray, value.testUnpackedArray);
    assert.deepEqual(value.testPackedArray.array[5]?.testChoice, { array32: [10, 11] });
    const encoded = serialize(PackedVariableArray, value);
    assert.equal(encoded.bitSize, 12549);
    assert.deepEqual(encoded.buffer, bytes);
});

test("choice parameters are not payload; unions require one valid tag", () => {
    assert.deepEqual(serialize(UInt64ParamChoice, { valueB: -2 }, 3n).buffer, Uint8Array.of(0xff, 0xfe));
    assert.deepEqual(deserialize(UInt64ParamChoice, new Uint8Array(), 5n), {});
    assert.throws(() => serialize(UInt64ParamChoice, { valueA: 0 }, 3n), /choice/);
    assert.throws(() => serialize(TestUnion, { value16: 1, array32: [1, 2] }), /Multiple fields/);
    assert.throws(() => deserialize(TestUnion, Uint8Array.of(9)), /branch/);
});

test("empty variants use zero bits, but arrays of empty elements are still bounded", () => {
    assert.equal(serialize(EmptyChoice, {}, 3).bitSize, 0);
    assert.deepEqual(deserialize(EmptyUnion, new Uint8Array()), {});
    assert.throws(() => deserialize(AutoArray, Uint8Array.of(0x83, 0xff, 0xff, 0xff, 0xff)), /limit/i);
});

test("lengths and parameters propagate into recursive children", () => {
    const block: Block = {
        dataBytes: [1, 2], blockTerminator: 1, nextData: { dataBytes: [3], blockTerminator: 0 },
    };
    const bytes = Uint8Array.of(1, 2, 1, 3, 0);
    assert.deepEqual(serialize(Block, block, 2).buffer, bytes);
    assert.deepEqual(deserialize(Block, bytes, 2), block);
    assert.throws(() => serialize(Block, block, 1));
});

test("a compound used as a parameter carries its own arguments without adding wire fields", () => {
    const holder: ParameterizedParamHolder = {
        parameter: 11,
        param: { value: 16, extraValue: 77 },
        parameterizedParam: { value: 42, extraValue: 0xdeadbeef },
    };
    const bytes = Uint8Array.of(0, 11, 0, 16, 0, 0, 0, 77, 0, 42, 0xde, 0xad, 0xbe, 0xef);
    assert.deepEqual(serialize(ParameterizedParamHolder, holder).buffer, bytes);
    assert.deepEqual(deserialize(ParameterizedParamHolder, bytes), holder);
    const selector = { $parameters: { extended: true } };
    assert.deepEqual(deserialize(TestChoice, Uint8Array.of(1, 2), selector), { field16: 258 });
});

test("template arguments select different wire layouts for the same field definition", () => {
    const value = {
        templateArgumentInternal: { boolField: true, expressionField: -17 },
        templateArgumentExternal: { boolField: false },
    };
    const bits = serialize(FullTemplateArgumentHolder, value);
    assert.equal(bits.bitSize, 34);
    assert.deepEqual(deserialize(FullTemplateArgumentHolder, bits), value);
});

test("lengthof in constraints and defaults counts UTF-8 bytes, not UTF-16 units", () => {
    const bits = serialize(LengthOfFunctions, {
        fixedArray: Array<number>(10).fill(0), numElements: 0, variableArray: [],
        strField: "\u20ac".repeat(4), bytesField: new Uint8Array(11), strArray: [], bytesArray: [],
    });
    assert.equal(deserialize(LengthOfFunctions, bits).literalLengthField, 10);
});

test("a zero divisor read from the wire is rejected before decoding a computed array", () => {
    assert.throws(() => deserialize(CheckedDivision, Uint8Array.of(0, 0, 17)), /zero/i);
});

test("read-only codecs resolve imported aliases even with cyclic package imports", () => {
    assert.equal("write" in SubtypeImported, false);
    assert.deepEqual(deserialize(SubtypeImported, Uint8Array.of(0, 0, 0, 7)), { subTest: { value: 7 } });
});

test("constraints apply to both encoding and decoding, and unknown enum values fail", () => {
    assert.throws(() => serialize(StructureConstraints, { blackColor: BasicColor.RED, hasPurple: false }),
        /Constraint/);
    assert.throws(() => deserialize(StructureConstraints, Uint8Array.of(1, 0)), /Constraint/);
    assert.throws(() => deserialize(StructureConstraints, Uint8Array.of(255, 0)), /Unknown value/);
});

test("defaults and optional alignment are applied only when used", () => {
    const value = deserialize(StructureDefaultValues, serialize(StructureDefaultValues, {}));
    assert.equal(value.stringValue, "string");
    assert.equal(value.bit4Value, 15);
    assert.equal(serialize(AutoOptionalMemberAlignment, { field: 1 }).bitSize, 33);
    const present = { autoOptionalField: 0, field: -1 };
    const bits = serialize(AutoOptionalMemberAlignment, present);
    assert.equal(bits.bitSize, 96);
    assert.deepEqual(deserialize(AutoOptionalMemberAlignment, bits), present);
});

test("an extended schema distinguishes final padding from a new field", () => {
    const original = serialize(Original, { value: 7 });
    assert.deepEqual(deserialize(Extended, original.buffer), { value: 7 });
    const extended = serialize(Extended, { value: 7, extendedValue: 42n });
    assert.equal(extended.bitSize, 72);
    assert.deepEqual(deserialize(Original, extended), { value: 7 });
    assert.equal(deserialize(Extended, extended).extendedValue, 42n);
});

test("serialization initializes offsets, and decoding checks them", () => {
    const holder = { autoArrayOffset: 0, forceAlignment: 0, autoArray: [0, 1, 2, 3, 4] };
    const bits = serialize(AutoArrayHolder, holder);
    assert.equal(holder.autoArrayOffset, 5);
    assert.deepEqual(bits.buffer, fixture("offsets", "packed_auto_array_offset"));
    assert.deepEqual(deserialize(AutoArrayHolder, bits), holder);
    bits.buffer[3] = 4;
    assert.throws(() => deserialize(AutoArrayHolder, bits), /offset/);

    const indexed = { offsets: [0, 0, 0, 0, 0], spacer: 1, data: [true, false, true, false, true] };
    const encoded = serialize(BoolIndexedOffsetArray, indexed);
    assert.deepEqual(indexed.offsets, [21, 22, 23, 24, 25]);
    assert.deepEqual(deserialize(BoolIndexedOffsetArray, encoded), indexed);
});
