import assert from "node:assert/strict";
import test from "node:test";
import { BitBuffer, BitStreamReader, BitStreamWriter } from "../dist/bitstream.js";
import {
    PackingWriter, bigInt, bigUInt, int, readArray, uint, varInt, varInt16, varInt32, varInt64,
    varSize, varUInt, varUInt16, varUInt32, varUInt64, writeArray
} from "../dist/packing.js";

function encode(codec, values, length = values.length, packed = true) {
    const writer = new BitStreamWriter();
    writeArray(writer, values, length, packed, (w, value, index, context) => codec.write(w, value, context));
    return writer.toBitBuffer();
}

function decode(codec, buffer, length, packed = true) {
    const reader = new BitStreamReader(buffer);
    const values = readArray(reader, length, packed, (r, index, context) => codec.read(r, context));
    assert.equal(reader.remainingBits, 0);
    return values;
}

// Wire vectors from the encoding guide and the Python runtime's Array.write_packed / DeltaContext.
function checkVector(codec, values, bitSize, bytes, length = values.length, packed = true) {
    const actual = encode(codec, values, length, packed);
    const expected = new BitBuffer(Uint8Array.from(bytes), bitSize);
    assert.equal(actual.bitSize, bitSize);
    assert.deepEqual(actual.buffer, expected.buffer);
    assert.deepEqual(decode(codec, expected, length, packed), values);
}

test("explicit and auto arrays omit descriptors when unpacked or empty", () => {
    checkVector(uint(8), [0xbe, 0xeb], 16, [0xbe, 0xeb], 2, false);
    checkVector(uint(8), [0xbe, 0xeb], 24, [0x02, 0xbe, 0xeb], "auto", false);
    checkVector(uint(8), [], 0, []);
    checkVector(uint(8), [], 8, [0x00], "auto");
    checkVector(uint(8), [0xab], 9, [0x55, 0x80]);
});

test("packed integer vectors include signed, constant, tied and unprofitable deltas", () => {
    checkVector(uint(8), [11, 12, 15, 22, 23], 31, [0x86, 0x16, 0x26, 0xe2]);
    checkVector(int(8), [8, 4, 0, -4, -8], 31, [0x86, 0x11, 0x99, 0x98]);
    checkVector(int(16), [-271, -271, -271, -271, -271], 31, [0x05, 0x81, 0xfd, 0xe2], "auto");
    checkVector(uint(8), [1, 2], 17, [0x00, 0x81, 0x00]);
    checkVector(uint(8), [0, 250, 251, 252, 253], 41, [0x00, 0x7d, 0x7d, 0xfe, 0x7e, 0x80]);
});

test("packing variable integers accounts for actual encoded sizes after the first value", () => {
    checkVector(varSize, [128, 127], 25, [0x40, 0x80, 0x3f, 0x80]);
    checkVector(varSize, [127, 128], 17, [0x82, 0xfe, 0x80]);
    checkVector(varUInt32, [126, 127, 128, 129], 29, [0x04, 0x82, 0xfc, 0xa8], "auto");
    checkVector(varInt32, [-64, -63, -62, -60], 32, [0x85, 0x80, 0x80, 0x4a]);
    checkVector(varInt, Array(3).fill(-(1n << 63n)), 15, [0x81, 0x00]);
});

test("bigint deltas retain precision and use the 62-bit magnitude limit", () => {
    const max = (1n << 64n) - 1n;
    checkVector(bigUInt(64), [max, max - 1n, max - 2n, max - 3n], 85,
        [0x04, 0x83, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xf8], "auto");
    const fitting = [0n, (1n << 62n) - 1n, 100n, 200n, 300n, 400n, 500n, 600n, 700n];
    const packed = encode(bigUInt(64), fitting);
    assert.equal(packed.bitSize, 575);
    assert.deepEqual(decode(bigUInt(64), packed, fitting.length), fitting);
    const tooWide = [max, max - (1n << 62n), max];
    const unpacked = encode(varUInt, tooWide);
    assert.equal(unpacked.bitSize, 217);
    assert.deepEqual(decode(varUInt, unpacked, tooWide.length), tooWide);
});

test("absent optional fields do not start or advance a delta sequence", () => {
    const optional = {
        write(writer, value, context) {
            writer.writeBool(value !== undefined);
            if (value !== undefined) {
                int(8).write(writer, value, context.child("number"));
            }
        },
        read(reader, context) {
            return reader.readBool() ? int(8).read(reader, context.child("number")) : undefined;
        }
    };
    checkVector(optional, [undefined, 11, undefined, 15, 20], 28, [0x61, 0x85, 0xa9, 0x50]);
});

test("compound fields independently select delta, unpacked and constant descriptors", () => {
    const compound = {
        write(writer, item, context) {
            varUInt16.write(writer, item.value, context.child("value"));
            writer.writeBool(item.other !== undefined);
            if (item.other !== undefined) {
                int(8).write(writer, item.other, context.child("other"));
            }
            bigUInt(64).write(writer, item.inner.value, context.child("inner").child("value"));
        },
        read(reader, context) {
            return {
                value: varUInt16.read(reader, context.child("value")),
                other: reader.readBool() ? int(8).read(reader, context.child("other")) : undefined,
                inner: { value: bigUInt(64).read(reader, context.child("inner").child("value")) }
            };
        }
    };
    const values = [undefined, 42, undefined, -127].map((other, index) => ({
        value: 127 + index, other, inner: { value: (1n << 64n) - 1n }
    }));
    checkVector(compound, values, 121,
        [0x04, 0x82, 0xfe, 0x81, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe, 0xc5, 0x49, 0xc0, 0x80], "auto");
});

test("nested arrays use fresh contexts and mark scratch writes so offsets are only recorded once", () => {
    const positions = [];
    const row = {
        write(writer, values) {
            writeArray(writer, values, "auto", true, (w, value, index, context) => {
                if (!(w instanceof PackingWriter)) {
                    positions.push([index, w.bitPosition]);
                }
                uint(8).write(w, value, context);
            });
        },
        read(reader) {
            return readArray(reader, "auto", true, (r, index, context) => uint(8).read(r, context));
        }
    };
    checkVector(row, [[1, 2, 3], [255, 255]], 58, [0x02, 0x03, 0x82, 0x02, 0xa0, 0x50, 0x3f, 0xc0], "auto");
    assert.deepEqual(positions, [[0, 16], [1, 31], [2, 33], [0, 43], [1, 58]]);
});

test("implicit arrays consume whole fixed-size elements, leaving trailing padding", () => {
    const writer = new BitStreamWriter();
    writer.writeBool(true);
    writeArray(writer, [0x1234, 0xabcd], "implicit", false, (w, value, index, context) => {
        assert.equal(context, undefined);
        w.writeBits(value, 16);
    });
    const reader = new BitStreamReader(writer.toBitBuffer().buffer);
    assert.equal(reader.readBool(), true);
    assert.deepEqual(readArray(reader, "implicit", false, r => r.readBits(16)), [0x1234, 0xabcd]);
    assert.equal(reader.remainingBits, 7);
    assert.deepEqual(readArray(reader, "implicit", false, () => assert.fail()), []);
});

test("implicit arrays forbid packing, zero progress and non-byte or changing widths", () => {
    const reader = () => new BitStreamReader(new Uint8Array(4));
    assert.throws(() => readArray(reader(), "implicit", true, () => 0), RangeError);
    assert.throws(() => encode(uint(8), [1], "implicit"), RangeError);
    assert.throws(() => readArray(reader(), "implicit", false, () => 0), RangeError);
    assert.throws(() => readArray(reader(), "implicit", false, r => r.readBool()), RangeError);
    assert.throws(() => readArray(reader(), "implicit", false, (r, i) => r.readBits(i ? 16 : 8)), RangeError);
    assert.throws(() => writeArray(new BitStreamWriter(), [1], "implicit", false, () => {}), RangeError);
    assert.throws(() => encode(uint(7), [1], "implicit", false), RangeError);
});

test("invalid lengths fail and the reader charges declared sizes before visiting elements", () => {
    for (const length of [-1, 0.5, NaN, 2 ** 32]) {
        assert.throws(() => decode(uint(8), new Uint8Array(), length), RangeError);
        assert.throws(() => encode(uint(8), [], length), RangeError);
    }
    assert.throws(() => encode(uint(8), [0, 1], 1), RangeError);
    for (const length of [0x7fff_ffff, "auto"]) {
        const reader = new BitStreamReader(Uint8Array.of(0x83, 0xff, 0xff, 0xff, 0xff));
        reader.chargeArray = count => {
            assert.equal(count, 0x7fff_ffff);
            throw new RangeError("Read limit");
        };
        assert.throws(() => readArray(reader, length, true, () => assert.fail()), /Read limit/);
    }
});

test("integer codecs reject invalid widths, wrong types and out-of-range delta values", () => {
    for (const factory of [uint, int, bigUInt, bigInt]) {
        assert.throws(() => factory(0), RangeError);
        assert.throws(() => factory(3.5), RangeError);
        assert.throws(() => factory(factory === int || factory === uint ? 33 : 65), RangeError);
    }
    assert.throws(() => encode(uint(8), [1, 2, 3n]), TypeError);
    assert.throws(() => encode(bigInt(64), [1n, 2n, 3]), TypeError);
    assert.throws(() => encode(int(16), [1, 2, 2.5]), RangeError);
    const limits = [
        [uint(32), 0, 2 ** 32 - 1], [int(8), -128, 127],
        [bigUInt(64), 0n, 2n ** 64n - 1n], [bigInt(64), -(2n ** 63n), 2n ** 63n - 1n],
        [varSize, 0, 2 ** 31 - 1], [varInt16, -16383, 16383], [varUInt16, 0, 32767],
        [varInt32, 1 - 2 ** 28, 2 ** 28 - 1], [varUInt32, 0, 2 ** 29 - 1],
        [varInt64, 1n - 2n ** 56n, 2n ** 56n - 1n], [varUInt64, 0n, 2n ** 57n - 1n],
        [varInt, -(2n ** 63n), 2n ** 63n - 1n], [varUInt, 0n, 2n ** 64n - 1n]
    ];
    for (const [codec, min, max] of limits) {
        for (const [edge, delta] of [[min, -1], [max, 1]]) {
            const invalid = typeof edge === "bigint" ? edge + BigInt(delta) : edge + delta;
            assert.throws(() => encode(codec, [edge, edge, invalid]), RangeError);
            const writer = new BitStreamWriter();
            writer.writeBool(true);
            writer.writeBits(1, 6);
            codec.write(writer, edge);
            writer.writeSignedBits(delta, 2);
            assert.throws(() => decode(codec, writer.toBitBuffer(), 2), RangeError);
        }
    }
});
