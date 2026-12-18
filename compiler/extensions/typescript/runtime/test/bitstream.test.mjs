import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { BitBuffer, BitStreamReader, BitStreamWriter, lengthOfString } from "../dist/bitstream.js";

function fromHex(hex) {
    return Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
}

function toHex(bytes) {
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readerOf(hex, bitSize) {
    return new BitStreamReader(new BitBuffer(fromHex(hex), bitSize));
}

function assertWritten(write, expectedHex, expectedBitSize = expectedHex.length * 4) {
    const writer = new BitStreamWriter();
    write(writer);
    const bitBuffer = writer.toBitBuffer();
    assert.equal(toHex(bitBuffer.buffer), expectedHex);
    assert.equal(bitBuffer.bitSize, expectedBitSize);
    assert.equal(writer.bitPosition, expectedBitSize);
}

function assertBitBuffer(bitBuffer, expectedHex, expectedBitSize) {
    assert.ok(bitBuffer instanceof BitBuffer);
    assert.equal(toHex(bitBuffer.buffer), expectedHex);
    assert.equal(bitBuffer.bitSize, expectedBitSize);
}

const END_OF_STREAM = /Unexpected end of stream/;

// independent vectors produced by the Python runtime (compiler/extensions/python/runtime)
const VAR_VECTORS = {
    VarInt16: [
        [-16383, "ffff"], [-64, "c040"], [-63, "bf"], [-1, "81"], [0, "00"], [1, "01"], [63, "3f"], [64, "4040"],
        [16383, "7fff"],
    ],
    VarInt32: [
        [-268435455, "ffffffff"], [-1048576, "c0a08000"], [-1048575, "ffff7f"], [-8192, "c0c000"], [-8191, "ff7f"],
        [-64, "c040"], [-63, "bf"], [-1, "81"], [0, "00"], [1, "01"], [63, "3f"], [64, "4040"], [8191, "7f7f"],
        [8192, "40c000"], [1048575, "7fff7f"], [1048576, "40a08000"], [268435455, "7fffffff"],
    ],
    VarUInt16: [
        [0, "00"], [1, "01"], [127, "7f"], [128, "8080"], [32767, "ffff"],
    ],
    VarUInt32: [
        [0, "00"], [1, "01"], [127, "7f"], [128, "8100"], [16383, "ff7f"], [16384, "818000"], [2097151, "ffff7f"],
        [2097152, "80c08000"], [536870911, "ffffffff"],
    ],
    VarSize: [
        [0, "00"], [1, "01"], [127, "7f"], [128, "8100"], [16383, "ff7f"], [16384, "818000"], [2097151, "ffff7f"],
        [2097152, "81808000"], [268435455, "ffffff7f"], [268435456, "80c0808000"], [2147483647, "83ffffffff"],
    ],
    VarInt64: [
        [-72057594037927935n, "ffffffffffffffff"], [-9927935178558959n, "c8e8d6bca6d7cdef"],
        [-281474976710656n, "c0a0808080808000"], [-281474976710655n, "ffffffffffff7f"],
        [-2199023255552n, "c0c08080808000"], [-2199023255551n, "ffffffffff7f"], [-17179869184n, "c0c080808000"],
        [-17179869183n, "ffffffff7f"], [-2147483648n, "c880808000"], [-2147483647n, "c7ffffff7f"],
        [-134217728n, "c0c0808000"], [-134217727n, "ffffff7f"], [-1048576n, "c0c08000"], [-1048575n, "ffff7f"],
        [-8192n, "c0c000"], [-8191n, "ff7f"], [-64n, "c040"], [-63n, "bf"], [-1n, "81"], [0n, "00"], [1n, "01"],
        [63n, "3f"], [64n, "4040"], [8191n, "7f7f"], [8192n, "40c000"], [1048575n, "7fff7f"],
        [1048576n, "40c08000"], [134217727n, "7fffff7f"], [134217728n, "40c0808000"], [2147483647n, "47ffffff7f"],
        [2147483648n, "4880808000"], [17179869183n, "7fffffff7f"], [17179869184n, "40c080808000"],
        [2199023255551n, "7fffffffff7f"], [2199023255552n, "40c08080808000"], [281474976710655n, "7fffffffffff7f"],
        [281474976710656n, "40a0808080808000"], [9927935178558959n, "48e8d6bca6d7cdef"],
        [72057594037927935n, "7fffffffffffffff"],
    ],
    VarUInt64: [
        [0n, "00"], [1n, "01"], [127n, "7f"], [128n, "8100"], [16383n, "ff7f"], [16384n, "818000"],
        [2097151n, "ffff7f"], [2097152n, "81808000"], [268435455n, "ffffff7f"], [268435456n, "8180808000"],
        [2147483647n, "87ffffff7f"], [2147483648n, "8880808000"], [34359738367n, "ffffffff7f"],
        [34359738368n, "818080808000"], [4398046511103n, "ffffffffff7f"], [4398046511104n, "81808080808000"],
        [562949953421311n, "ffffffffffff7f"], [562949953421312n, "80c0808080808000"],
        [81985529216486895n, "c8e8d6bca6d7cdef"], [144115188075855871n, "ffffffffffffffff"],
    ],
    VarInt: [
        [-9223372036854775808n, "80"], [-9223372036854775807n, "ffffffffffffffffff"],
        [-81985529216486895n, "c0c8e8d6bca6d7cdef"], [-36028797018963968n, "c0a080808080808000"],
        [-36028797018963967n, "ffffffffffffff7f"], [-281474976710656n, "c0c0808080808000"],
        [-281474976710655n, "ffffffffffff7f"], [-2199023255552n, "c0c08080808000"],
        [-2199023255551n, "ffffffffff7f"], [-17179869184n, "c0c080808000"], [-17179869183n, "ffffffff7f"],
        [-2147483648n, "c880808000"], [-2147483647n, "c7ffffff7f"], [-134217728n, "c0c0808000"],
        [-134217727n, "ffffff7f"], [-1048576n, "c0c08000"], [-1048575n, "ffff7f"], [-8192n, "c0c000"],
        [-8191n, "ff7f"], [-64n, "c040"], [-63n, "bf"], [-1n, "81"], [0n, "00"], [1n, "01"], [63n, "3f"],
        [64n, "4040"], [8191n, "7f7f"], [8192n, "40c000"], [1048575n, "7fff7f"], [1048576n, "40c08000"],
        [134217727n, "7fffff7f"], [134217728n, "40c0808000"], [2147483647n, "47ffffff7f"],
        [2147483648n, "4880808000"], [17179869183n, "7fffffff7f"], [17179869184n, "40c080808000"],
        [2199023255551n, "7fffffffff7f"], [2199023255552n, "40c08080808000"], [281474976710655n, "7fffffffffff7f"],
        [281474976710656n, "40c0808080808000"], [36028797018963967n, "7fffffffffffff7f"],
        [36028797018963968n, "40a080808080808000"], [81985529216486895n, "40c8e8d6bca6d7cdef"],
        [9223372036854775807n, "7fffffffffffffffff"],
    ],
    VarUInt: [
        [0n, "00"], [1n, "01"], [127n, "7f"], [128n, "8100"], [16383n, "ff7f"], [16384n, "818000"],
        [2097151n, "ffff7f"], [2097152n, "81808000"], [268435455n, "ffffff7f"], [268435456n, "8180808000"],
        [2147483647n, "87ffffff7f"], [2147483648n, "8880808000"], [34359738367n, "ffffffff7f"],
        [34359738368n, "818080808000"], [4398046511103n, "ffffffffff7f"], [4398046511104n, "81808080808000"],
        [562949953421311n, "ffffffffffff7f"], [562949953421312n, "8180808080808000"],
        [72057594037927935n, "ffffffffffffff7f"], [72057594037927936n, "80c080808080808000"],
        [81985529216486895n, "80c8e8d6bca6d7cdef"], [18446744073709551615n, "ffffffffffffffffff"],
    ],
};

describe("BitBuffer", () => {
    test("keeps the buffer and defaults the bit size to all its bits", () => {
        const bytes = fromHex("a5c0");
        const bitBuffer = new BitBuffer(bytes);
        assert.equal(bitBuffer.buffer, bytes);
        assert.equal(bitBuffer.bitSize, 16);
        assert.equal(new BitBuffer(bytes, 10).bitSize, 10);
        assert.equal(new BitBuffer(new Uint8Array(0)).bitSize, 0);
    });

    test("rejects an invalid buffer or bit size", () => {
        assert.throws(() => new BitBuffer([0xa5, 0xc0], 10), TypeError);
        for (const bitSize of [17, -1, 1.5, NaN, Infinity]) {
            assert.throws(() => new BitBuffer(fromHex("a5c0"), bitSize), RangeError);
        }
    });
});

describe("encoding guide examples", () => {
    test("employee structure", () => {
        const hex = "20094a6f6520536d697468138800";
        assertWritten((writer) => {
            writer.writeBits(32, 8);
            writer.writeString("Joe Smith");
            writer.writeBits(5000, 16);
            writer.writeBits(0, 8);
        }, hex);
        const reader = readerOf(hex);
        assert.equal(reader.readBits(8), 32);
        assert.equal(reader.readString(), "Joe Smith");
        assert.equal(reader.readBits(16), 5000);
        assert.equal(reader.readBits(8), 0);
        assert.equal(reader.remainingBits, 0);
    });

    test("int16, bit:12 and float16", () => {
        assertWritten((writer) => writer.writeSignedBits(513, 16), "0201");
        assertWritten((writer) => writer.writeSignedBits(-513, 16), "fdff");
        assertWritten((writer) => writer.writeBits(513, 12), "2010", 12);
        assertWritten((writer) => writer.writeFloat16(8.0), "4800");
        assert.equal(readerOf("0201").readSignedBits(16), 513);
        assert.equal(readerOf("fdff").readSignedBits(16), -513);
        assert.equal(readerOf("2010", 12).readBits(12), 513);
        assert.equal(readerOf("4800").readFloat16(), 8.0);
    });

    test("string, extern and bytes", () => {
        assertWritten((writer) => writer.writeString("Zserio is cool"), "0e5a736572696f20697320636f6f6c");
        assertWritten((writer) => writer.writeBitBuffer(new BitBuffer(fromHex("a5c0"), 10)), "0aa5c0", 18);
        assertWritten((writer) => writer.writeBytes(fromHex("deadbeef")), "04deadbeef");
        assert.equal(readerOf("0e5a736572696f20697320636f6f6c").readString(), "Zserio is cool");
        assertBitBuffer(readerOf("0aa5c0", 18).readBitBuffer(), "a5c0", 10);
        assert.deepEqual(readerOf("04deadbeef").readBytes(), fromHex("deadbeef"));
    });

    test("structure, optional member and union", () => {
        assertWritten((writer) => {
            writer.writeBits(7, 4);
            writer.writeBits(127, 8);
            writer.writeBits(13, 4);
        }, "77fd");
        assertWritten((writer) => {
            writer.writeBool(true);
            writer.writeSignedBits(1054780911, 32);
        }, "9f6f56f780", 33);
        assertWritten((writer) => {
            writer.writeVarSize(1);
            writer.writeBits(0xdead, 16);
        }, "01dead");

        const reader = readerOf("9f6f56f780", 33);
        assert.equal(reader.readBool(), true);
        assert.equal(reader.readSignedBits(32), 1054780911);
        assert.equal(reader.remainingBits, 0);
    });

    test("packed array of uint8", () => {
        const deltas = [1, 3, 7, 1];
        assertWritten((writer) => {
            writer.writeBool(true);
            writer.writeBits(3, 6);
            writer.writeBits(11, 8);
            for (const delta of deltas) {
                writer.writeSignedBigBits(BigInt(delta), 4);
            }
        }, "861626e2", 31);

        const reader = readerOf("861626e2", 31);
        assert.equal(reader.readBool(), true);
        assert.equal(reader.readBits(6), 3);
        assert.equal(reader.readBits(8), 11);
        assert.deepEqual(deltas.map(() => reader.readSignedBigBits(4)), [1n, 3n, 7n, 1n]);
        assert.equal(reader.remainingBits, 0);
    });
});

describe("fixed size integers", () => {
    test("reads extrema", () => {
        assert.equal(readerOf("ffffffff").readBits(32), 4294967295);
        assert.equal(readerOf("ffffffff").readSignedBits(32), -1);
        assert.equal(readerOf("80000000").readSignedBits(32), -2147483648);
        assert.equal(readerOf("7fffffff").readSignedBits(32), 2147483647);
        assert.equal(readerOf("80").readSignedBits(1), -1);
        assert.equal(readerOf("ffffffffffffffff").readBigBits(64), 18446744073709551615n);
        assert.equal(readerOf("8000000000000000").readSignedBigBits(64), -9223372036854775808n);
        assert.equal(readerOf("7fffffffffffffff").readSignedBigBits(64), 9223372036854775807n);
        assert.equal(readerOf("ffffffffffffffff").readSignedBigBits(53), -1n);
        assert.equal(readerOf("fffffffffffff8").readBigBits(53), 9007199254740991n);
    });

    test("writes extrema", () => {
        assertWritten((writer) => writer.writeBits(4294967295, 32), "ffffffff");
        assertWritten((writer) => writer.writeSignedBits(-2147483648, 32), "80000000");
        assertWritten((writer) => writer.writeSignedBits(2147483647, 32), "7fffffff");
        assertWritten((writer) => writer.writeSignedBits(-1, 1), "80", 1);
        assertWritten((writer) => writer.writeBigBits(18446744073709551615n, 64), "ffffffffffffffff");
        assertWritten((writer) => writer.writeSignedBigBits(-9223372036854775808n, 64), "8000000000000000");
        assertWritten((writer) => writer.writeSignedBigBits(9223372036854775807n, 64), "7fffffffffffffff");
    });

    test("writes and reads an unaligned mixed sequence", () => {
        // vector produced by the Python runtime
        const hex = "dfb579bdf14865d7ffffffffffffff6e5d4c3b2a1908ffffffffffffffffc064746b5e536ba6df00203000005fdccccc" +
                "cccccccd04e2df714156784ec24f026f56df778552f04580";
        assertWritten((writer) => {
            writer.writeBool(true);
            writer.writeBits(5, 3);
            writer.writeSignedBits(-3, 7);
            writer.writeBits(0xabcde, 20);
            writer.writeSignedBits(-123456789, 32);
            writer.writeBigBits(0x1fffffffffffffn, 53);
            writer.writeSignedBigBits(-0x123456789abcdefn, 61);
            writer.writeBigBits(0xffffffffffffffffn, 64);
            writer.writeVarInt(-9223372036854775808n);
            writer.writeVarUInt64(0x0123456789abcdn);
            writer.writeFloat16(-1.5);
            writer.writeFloat32(3.5);
            writer.writeFloat64(-0.1);
            writer.writeString("ž€𝄞");
            writer.writeBytes(fromHex("deadbeef"));
            writer.writeBitBuffer(new BitBuffer(fromHex("a5c0"), 10));
            writer.writeVarSize(300);
        }, hex, 571);

        const reader = readerOf(hex, 571);
        assert.equal(reader.readBool(), true);
        assert.equal(reader.readBits(3), 5);
        assert.equal(reader.readSignedBits(7), -3);
        assert.equal(reader.readBits(20), 0xabcde);
        assert.equal(reader.readSignedBits(32), -123456789);
        assert.equal(reader.readBigBits(53), 0x1fffffffffffffn);
        assert.equal(reader.readSignedBigBits(61), -0x123456789abcdefn);
        assert.equal(reader.readBigBits(64), 0xffffffffffffffffn);
        assert.equal(reader.readVarInt(), -9223372036854775808n);
        assert.equal(reader.readVarUInt64(), 0x0123456789abcdn);
        assert.equal(reader.readFloat16(), -1.5);
        assert.equal(reader.readFloat32(), 3.5);
        assert.equal(reader.readFloat64(), -0.1);
        assert.equal(reader.readString(), "ž€𝄞");
        assert.deepEqual(reader.readBytes(), fromHex("deadbeef"));
        assertBitBuffer(reader.readBitBuffer(), "a5c0", 10);
        assert.equal(reader.readVarSize(), 300);
        assert.equal(reader.bitPosition, 571);
        assert.equal(reader.remainingBits, 0);
    });

    test("rejects an invalid number of bits", () => {
        const reader = readerOf("ffffffffffffffffff");
        for (const numBits of [0, 33, 1.5, NaN]) {
            assert.throws(() => reader.readBits(numBits), RangeError);
            assert.throws(() => reader.readSignedBits(numBits), RangeError);
        }
        assert.throws(() => reader.readBigBits(65), RangeError);
        assert.throws(() => reader.readSignedBigBits(0), RangeError);
        assert.equal(reader.bitPosition, 0);

        const writer = new BitStreamWriter();
        assert.throws(() => writer.writeBits(0, 0), RangeError);
        assert.throws(() => writer.writeSignedBits(0, 33), RangeError);
        assert.throws(() => writer.writeBigBits(0n, 65), RangeError);
        assert.throws(() => writer.writeSignedBigBits(0n, 0), RangeError);
        assert.equal(writer.bitPosition, 0);
    });

    test("rejects values out of range without writing", () => {
        const writer = new BitStreamWriter();
        writer.writeBool(true);
        assert.throws(() => writer.writeBits(256, 8), RangeError);
        assert.throws(() => writer.writeBits(-1, 8), RangeError);
        assert.throws(() => writer.writeBits(1.5, 8), RangeError);
        assert.throws(() => writer.writeBits(NaN, 8), RangeError);
        assert.throws(() => writer.writeBits(4294967296, 32), RangeError);
        assert.throws(() => writer.writeSignedBits(128, 8), RangeError);
        assert.throws(() => writer.writeSignedBits(-129, 8), RangeError);
        assert.throws(() => writer.writeSignedBits(1, 1), RangeError);
        assert.throws(() => writer.writeBigBits(256n, 8), RangeError);
        assert.throws(() => writer.writeBigBits(-1n, 64), RangeError);
        assert.throws(() => writer.writeBigBits(18446744073709551616n, 64), RangeError);
        assert.throws(() => writer.writeSignedBigBits(9223372036854775808n, 64), RangeError);
        assert.throws(() => writer.writeSignedBigBits(-9223372036854775809n, 64), RangeError);
        assert.throws(() => writer.writeBits("1", 8), TypeError);
        assert.throws(() => writer.writeBigBits(1, 8), TypeError);
        assert.throws(() => writer.writeBool(1), TypeError);
        assert.equal(writer.bitPosition, 1);
        assertBitBuffer(writer.toBitBuffer(), "80", 1);
    });
});

describe("variable integers", () => {
    for (const [type, vectors] of Object.entries(VAR_VECTORS)) {
        test(`${type} vectors`, () => {
            for (const [value, hex] of vectors) {
                assertWritten((writer) => writer[`write${type}`](value), hex);
                const reader = readerOf(hex);
                assert.equal(reader[`read${type}`](), value, `${type} ${hex}`);
                assert.equal(reader.remainingBits, 0);
            }
        });
    }

    test("reads negative zero", () => {
        assert.equal(readerOf("80").readVarInt16(), 0);
        assert.equal(readerOf("80").readVarInt32(), 0);
        assert.equal(readerOf("80").readVarInt64(), 0n);
        assert.equal(readerOf("80").readVarInt(), -9223372036854775808n);
        assert.equal(readerOf("c000").readVarInt(), 0n);
    });

    test("rejects a varsize out of range", () => {
        assert.throws(() => readerOf("8480808000").readVarSize(), /out of range for varsize/);
        assert.throws(() => readerOf("ffffffffff").readVarSize(), /out of range for varsize/);
    });

    test("rejects truncated values", () => {
        assert.throws(() => readerOf("").readVarSize(), END_OF_STREAM);
        assert.throws(() => readerOf("80").readVarUInt16(), END_OF_STREAM);
        assert.throws(() => readerOf("c0").readVarInt32(), END_OF_STREAM);
        assert.throws(() => readerOf("ffffffffffffff").readVarInt64(), END_OF_STREAM);
        assert.throws(() => readerOf("ffffffffffffffff").readVarUInt(), END_OF_STREAM);
    });

    test("rejects values out of range", () => {
        const writer = new BitStreamWriter();
        const invalid = [
            ["VarInt16", 16384], ["VarInt16", -16384], ["VarUInt16", 32768], ["VarUInt16", -1],
            ["VarInt32", 268435456], ["VarInt32", -268435456], ["VarUInt32", 536870912], ["VarUInt32", 0.5],
            ["VarSize", 2147483648], ["VarSize", -1], ["VarSize", Infinity],
            ["VarInt64", 72057594037927936n], ["VarInt64", -72057594037927936n],
            ["VarUInt64", 144115188075855872n], ["VarUInt64", -1n],
            ["VarInt", 9223372036854775808n], ["VarInt", -9223372036854775809n],
            ["VarUInt", 18446744073709551616n], ["VarUInt", -1n],
        ];
        for (const [type, value] of invalid) {
            assert.throws(() => writer[`write${type}`](value), RangeError, `${type} ${value}`);
        }
        assert.throws(() => writer.writeVarInt64(1), TypeError);
        assert.throws(() => writer.writeVarSize(1n), TypeError);
        assert.equal(writer.bitPosition, 0);
    });
});

describe("floating point", () => {
    // value, float16, float32 and float64 encodings, cross-checked with the Python runtime
    const vectors = [
        [1.0, "3c00", "3f800000", "3ff0000000000000"],
        [-2.0, "c000", "c0000000", "c000000000000000"],
        [65504.0, "7bff", "477fe000", "40effc0000000000"],
        [-65504.0, "fbff", "c77fe000", "c0effc0000000000"],
        [2 ** -14, "0400", "38800000", "3f10000000000000"],
        [2 ** -24, "0001", "33800000", "3e70000000000000"],
        [1023 * 2 ** -24, "03ff", "387fc000", "3f0ff80000000000"],
        [-0, "8000", "80000000", "8000000000000000"],
        [Infinity, "7c00", "7f800000", "7ff0000000000000"],
        [-Infinity, "fc00", "ff800000", "fff0000000000000"],
        [NaN, "7e00", "7fc00000", "7ff8000000000000"],
    ];

    test("writes and reads IEEE 754 encodings", () => {
        for (const [value, hex16, hex32, hex64] of vectors) {
            assertWritten((writer) => writer.writeFloat16(value), hex16);
            assertWritten((writer) => writer.writeFloat32(value), hex32);
            assertWritten((writer) => writer.writeFloat64(value), hex64);
            assert.equal(readerOf(hex16).readFloat16(), value);
            assert.equal(readerOf(hex32).readFloat32(), value);
            assert.equal(readerOf(hex64).readFloat64(), value);
        }
    });

    test("writes float extrema", () => {
        assertWritten((writer) => writer.writeFloat32(3.4028234663852886e38), "7f7fffff");
        assertWritten((writer) => writer.writeFloat32(2 ** -149), "00000001");
        assertWritten((writer) => writer.writeFloat64(Number.MAX_VALUE), "7fefffffffffffff");
        assertWritten((writer) => writer.writeFloat64(Number.MIN_VALUE), "0000000000000001");
        assert.equal(readerOf("7f7fffff").readFloat32(), 3.4028234663852886e38);
        assert.equal(readerOf("0000000000000001").readFloat64(), Number.MIN_VALUE);
    });

    test("rounds float16 like the reference runtimes", () => {
        // vectors produced by the Python runtime: float32 first, then half away from zero
        const vectors = [
            [0.1, "2e66"], [1 / 3, "3555"], [1 + 2 ** -11, "3c01"], [1 + 3 * 2 ** -11, "3c02"], [2049, "6801"],
            [2051, "6802"], [65519, "7bff"], [65520, "7c00"], [65536, "7c00"], [70000, "7c46"], [1e8, "7df5"],
            [131071, "8000"], [3.4028234663852886e38, "7fff"], [2 ** -25, "0000"], [-(2 ** -25), "8000"],
            [1.5 * 2 ** -25, "0000"], [1023.5 * 2 ** -24, "0400"],
        ];
        for (const [value, hex] of vectors) {
            assertWritten((writer) => writer.writeFloat16(value), hex);
        }
        assertWritten((writer) => writer.writeFloat32(0.1), "3dcccccd");
        assert.equal(readerOf("2e66").readFloat16(), 0.0999755859375);
        assert.equal(readerOf("3dcccccd").readFloat32(), Math.fround(0.1));
    });

    test("reads NaN payloads as NaN", () => {
        assert.equal(readerOf("7c01").readFloat16(), NaN);
        assert.equal(readerOf("ffff").readFloat16(), NaN);
        assert.equal(readerOf("7f800001").readFloat32(), NaN);
        assert.equal(readerOf("7ff0000000000001").readFloat64(), NaN);
    });

    test("rejects finite values which overflow", () => {
        const writer = new BitStreamWriter();
        assert.throws(() => writer.writeFloat16(1e39), RangeError);
        assert.throws(() => writer.writeFloat16(-Number.MAX_VALUE), RangeError);
        assert.throws(() => writer.writeFloat16(-131071), RangeError);
        assert.throws(() => writer.writeFloat32(1e39), RangeError);
        assert.throws(() => writer.writeFloat32(-Number.MAX_VALUE), RangeError);
        assert.throws(() => writer.writeFloat64("1"), TypeError);
        assert.equal(writer.bitPosition, 0);
    });

    test("rejects truncated values", () => {
        assert.throws(() => readerOf("3c").readFloat16(), END_OF_STREAM);
        assert.throws(() => readerOf("3f8000").readFloat32(), END_OF_STREAM);
        assert.throws(() => readerOf("3ff00000000000").readFloat64(), END_OF_STREAM);
    });
});

describe("strings, bytes and bit buffers", () => {
    test("encodes UTF-8", () => {
        assertWritten((writer) => writer.writeString(""), "00");
        assertWritten((writer) => writer.writeString("ž€𝄞"), "09c5bee282acf09d849e");
        assert.equal(readerOf("09c5bee282acf09d849e").readString(), "ž€𝄞");
        assert.equal(readerOf("00").readString(), "");
    });

    test("writes and reads unaligned values", () => {
        // vector produced by the Python runtime
        const hex = "2154bc1969cd95c9a5bc0c03fe04";
        assertWritten((writer) => {
            writer.writeBits(1, 3);
            writer.writeBitBuffer(new BitBuffer(fromHex("a5c0"), 10));
            writer.writeBool(true);
            writer.writeString("Zserio");
            writer.writeBytes(fromHex("00ff81"));
        }, hex, 110);

        const reader = readerOf(hex, 110);
        assert.equal(reader.readBits(3), 1);
        assertBitBuffer(reader.readBitBuffer(), "a5c0", 10);
        assert.equal(reader.readBool(), true);
        assert.equal(reader.readString(), "Zserio");
        assert.deepEqual(reader.readBytes(), fromHex("00ff81"));
        assert.equal(reader.remainingBits, 0);
    });

    test("ignores bits behind the bit size of a written bit buffer", () => {
        assertWritten((writer) => writer.writeBitBuffer(new BitBuffer(fromHex("a5ff"), 10)), "0aa5c0", 18);
        assertWritten((writer) => writer.writeBitBuffer(new BitBuffer(fromHex("ff"), 0)), "00");
        assertBitBuffer(readerOf("00").readBitBuffer(), "", 0);
    });

    test("returns copies of the read bytes", () => {
        const bytes = fromHex("02abcd");
        const value = new BitStreamReader(bytes).readBytes();
        value[0] = 0;
        assert.deepEqual(bytes, fromHex("02abcd"));
        assert.deepEqual(new BitStreamReader(bytes).readBytes(), fromHex("abcd"));
    });

    test("computes UTF-8 lengths of strings", () => {
        assert.equal(lengthOfString(""), 0);
        assert.equal(lengthOfString("Zserio"), 6);
        assert.equal(lengthOfString("A\u20ac\u{1f30d}"), 8);
        assert.equal(lengthOfString("\u017e\u20ac\u{1d11e}"), 9);
        assert.throws(() => lengthOfString("a\ud800"), RangeError);
        assert.throws(() => lengthOfString(1), TypeError);
    });

    test("rejects strings with unpaired surrogates", () => {
        const writer = new BitStreamWriter();
        for (const value of ["\ud800", "a\udc00", "\udbff\ud800", "\ud834"]) {
            assert.throws(() => writer.writeString(value), RangeError);
        }
        assert.equal(writer.bitPosition, 0);
        assertWritten((writer) => writer.writeString("\ud834\udd1e"), "04f09d849e");
    });

    test("rejects invalid UTF-8", () => {
        const invalid = ["02c080", "0180", "02e282", "03eda080", "04f4908080", "01ff", "03e0809f", "04f08f8080"];
        for (const hex of invalid) {
            assert.throws(() => readerOf(hex).readString(), /invalid UTF-8/, hex);
        }
        const reader = readerOf("81c0408000", 34);
        assert.equal(reader.readBool(), true);
        assert.throws(() => reader.readString(), /invalid UTF-8/);
    });

    test("rejects lengths exceeding the stream", () => {
        assert.throws(() => readerOf("05616263").readString(), /String length 5 exceeds/);
        assert.throws(() => readerOf("0aff").readBytes(), /Bytes length 10 exceeds/);
        assert.throws(() => readerOf("10ff").readBitBuffer(), /Bit buffer length 16 exceeds/);
        assert.throws(() => readerOf("83ffffffff").readBytes(), /Bytes length 2147483647 exceeds/);
    });

    test("rejects invalid values", () => {
        const writer = new BitStreamWriter();
        assert.throws(() => writer.writeString(1), TypeError);
        assert.throws(() => writer.writeBytes([1, 2]), TypeError);
        assert.throws(() => writer.writeBitBuffer({ buffer: fromHex("ff"), bitSize: 8 }), TypeError);
        assert.equal(writer.bitPosition, 0);
    });
});

describe("stream positions, alignment and limits", () => {
    test("reads only the bits of a bit buffer", () => {
        const reader = new BitStreamReader(new BitBuffer(fromHex("ffff"), 12));
        assert.equal(reader.remainingBits, 12);
        assert.equal(reader.readBits(12), 4095);
        assert.equal(reader.bitPosition, 12);
        assert.throws(() => reader.readBool(), END_OF_STREAM);
    });

    test("leaves the position on a failed fixed size read", () => {
        const reader = readerOf("ab");
        assert.throws(() => reader.readBits(9), END_OF_STREAM);
        assert.throws(() => reader.readBigBits(64), END_OF_STREAM);
        assert.equal(reader.bitPosition, 0);
        assert.equal(reader.readBits(8), 0xab);
    });

    test("aligns the reader", () => {
        const reader = readerOf("ffffff");
        reader.readBits(3);
        reader.alignTo(8);
        assert.equal(reader.bitPosition, 8);
        reader.alignTo(8);
        reader.alignTo(1);
        assert.equal(reader.bitPosition, 8);
        reader.alignTo(24);
        assert.equal(reader.bitPosition, 24);
        assert.equal(reader.remainingBits, 0);
    });

    test("rejects reader alignment behind the stream", () => {
        const reader = readerOf("ffffff");
        reader.readBool();
        assert.throws(() => reader.alignTo(32), END_OF_STREAM);
        assert.equal(reader.bitPosition, 1);
        for (const alignment of [0, -8, 1.5, NaN]) {
            assert.throws(() => reader.alignTo(alignment), RangeError);
        }
    });

    test("aligns the writer with zero bits", () => {
        const writer = new BitStreamWriter();
        writer.writeBool(true);
        writer.alignTo(8);
        assert.equal(writer.bitPosition, 8);
        writer.alignTo(32);
        writer.writeBits(3, 2);
        assertBitBuffer(writer.toBitBuffer(), "80000000c0", 34);
        assert.throws(() => writer.alignTo(0), RangeError);
    });

    test("returns independent bit buffers from the writer", () => {
        const writer = new BitStreamWriter();
        assertBitBuffer(writer.toBitBuffer(), "", 0);
        writer.writeBits(5, 3);
        const first = writer.toBitBuffer();
        writer.writeBits(31, 5);
        assertBitBuffer(first, "a0", 3);
        assertBitBuffer(writer.toBitBuffer(), "bf", 8);
    });

    test("rejects invalid reader arguments", () => {
        assert.throws(() => new BitStreamReader([1, 2]), TypeError);
        assert.throws(() => new BitStreamReader({ buffer: fromHex("ff"), bitSize: 8 }), TypeError);
        assert.throws(() => new BitStreamReader(fromHex("ff"), { memoryLimit: -1 }), RangeError);
        assert.throws(() => new BitStreamReader(fromHex("ff"), { maxDepth: 1.5 }), RangeError);
    });

    test("charges array memory against the limit", () => {
        const reader = new BitStreamReader(fromHex("ff"), { memoryLimit: 48 });
        reader.chargeArray(1);
        reader.chargeArray(0);
        reader.chargeArray(1);
        assert.throws(() => reader.chargeArray(1), /Memory limit of 48 bytes exceeded/);
        reader.chargeArray(0);
        for (const length of [-1, 1.5, NaN, Infinity]) {
            assert.throws(() => reader.chargeArray(length), RangeError);
        }

        new BitStreamReader(fromHex("ff"), { memoryLimit: Infinity }).chargeArray(Number.MAX_SAFE_INTEGER);
    });

    test("limits array memory by default relative to the input size", () => {
        const small = new BitStreamReader(new Uint8Array(16));
        assert.throws(() => small.chargeArray(2147483647), /Memory limit/);
        small.chargeArray(16 * 8);

        // one element per input bit always fits
        const large = new BitStreamReader(new Uint8Array(1 << 20));
        large.chargeArray(8 << 20);
        assert.throws(() => large.chargeArray(2147483647), /Memory limit/);
    });

    test("limits the compound nesting depth", () => {
        const reader = readerOf("");
        for (let depth = 0; depth < 256; ++depth) {
            reader.enterCompound();
        }
        assert.throws(() => reader.enterCompound(), /Maximum nesting depth of 256/);
        for (let depth = 0; depth < 256; ++depth) {
            reader.leaveCompound();
        }
        assert.throws(() => reader.leaveCompound(), /without a matching enterCompound/);

        const limited = new BitStreamReader(new Uint8Array(0), { maxDepth: 1 });
        limited.enterCompound();
        assert.throws(() => limited.enterCompound(), /Maximum nesting depth of 1/);
        limited.leaveCompound();
        limited.enterCompound();
    });
});

describe("round trip", () => {
    function createRandom(seed) {
        let state = seed;
        return () => {
            state ^= state << 13;
            state ^= state >>> 17;
            state ^= state << 5;
            return (state >>> 0) / 4294967296;
        };
    }

    test("reads back random values at random bit positions", () => {
        const random = createRandom(0x2545f491);
        const integer = (min, max) => min + Math.floor(random() * (max - min + 1));
        const bigUnsigned = (numBits) => {
            let value = 0n;
            for (let bits = 0; bits < numBits; bits += 32) {
                value = (value << 32n) | BigInt(integer(0, 0xffffffff));
            }
            return BigInt.asUintN(numBits, value >> BigInt(integer(0, numBits - 1)));
        };
        const bigSigned = (magnitudeBits) => {
            const magnitude = bigUnsigned(magnitudeBits);
            return integer(0, 1) === 0 ? magnitude : -magnitude;
        };
        const codePoint = () => {
            const ranges = [[0x20, 0x7f], [0x80, 0x7ff], [0x800, 0xd7ff], [0xe000, 0xffff], [0x10000, 0x10ffff]];
            const [min, max] = ranges[integer(0, ranges.length - 1)];
            return integer(min, max);
        };
        const float16 = () => {
            const reader = new BitStreamReader(Uint8Array.of(integer(0, 0x7b), integer(0, 0xff)));
            return integer(0, 1) === 0 ? reader.readFloat16() : -reader.readFloat16();
        };
        const generators = [
            () => { const n = integer(1, 32); return ["Bits", integer(0, 2 ** n - 1), n]; },
            () => { const n = integer(1, 32); return ["SignedBits", integer(-(2 ** (n - 1)), 2 ** (n - 1) - 1), n]; },
            () => { const n = integer(1, 64); return ["BigBits", bigUnsigned(n), n]; },
            () => { const n = integer(1, 64); return ["SignedBigBits", BigInt.asIntN(n, bigUnsigned(n)), n]; },
            () => ["Bool", integer(0, 1) === 1],
            () => ["VarInt16", integer(-16383, 16383)],
            () => ["VarInt32", integer(-268435455, 268435455)],
            () => ["VarUInt16", integer(0, 32767)],
            () => ["VarUInt32", integer(0, 536870911)],
            () => ["VarSize", integer(0, 2147483647) >>> integer(0, 31)],
            () => ["VarInt64", bigSigned(56)],
            () => ["VarUInt64", bigUnsigned(57)],
            () => ["VarInt", BigInt.asIntN(64, bigUnsigned(64))],
            () => ["VarUInt", bigUnsigned(64)],
            () => ["Float16", float16()],
            () => ["Float32", Math.fround((random() - 0.5) * 2 ** integer(-140, 120))],
            () => ["Float64", (random() - 0.5) * 2 ** integer(-1000, 1000)],
            () => ["String", String.fromCodePoint(...Array.from({ length: integer(0, 6) }, codePoint))],
            () => ["Bytes", Uint8Array.from({ length: integer(0, 6) }, () => integer(0, 255))],
            () => {
                const bitSize = integer(0, 20);
                const bytes = Uint8Array.from({ length: Math.ceil(bitSize / 8) }, () => integer(0, 255));
                if (bitSize % 8 !== 0) {
                    bytes[bytes.length - 1] &= 0xff << (8 - bitSize % 8);
                }
                return ["BitBuffer", new BitBuffer(bytes, bitSize)];
            },
        ];

        const operations = Array.from({ length: 3000 }, () => generators[integer(0, generators.length - 1)]());
        const writer = new BitStreamWriter();
        for (const [type, value, ...args] of operations) {
            writer[`write${type}`](value, ...args);
        }
        const bitBuffer = writer.toBitBuffer();

        const reader = new BitStreamReader(bitBuffer);
        for (const [type, value, ...args] of operations) {
            const read = reader[`read${type}`](...args);
            if (type === "BitBuffer") {
                assertBitBuffer(read, toHex(value.buffer), value.bitSize);
            } else {
                assert.deepEqual(read, value, `${type} ${value}`);
            }
        }
        assert.equal(reader.remainingBits, 0);
    });
});
