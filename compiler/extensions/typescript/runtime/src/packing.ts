import { type BitStreamReader, BitStreamWriter } from "./bitstream.js";

type Integer = number | bigint;
type ArrayLength = number | "auto" | "implicit";

export interface IntegerCodec<T extends Integer> {
    read(reader: BitStreamReader, context?: PackingContext): T;
    write(writer: BitStreamWriter, value: T, context?: PackingContext): void;
}

/** Scratch writer for measuring packed fields, not for initializing or checking offsets. */
export class PackingWriter extends BitStreamWriter {}

const MAX_BIT_NUMBER_BITS = 6;
const MAX_BIT_NUMBER_LIMIT = 62;

class DeltaContext {
    private lastSample: bigint | undefined;
    private maxDelta = 0n;
    private deltaCount = 0;
    private unpackedBits = 0;

    private previous: bigint | undefined;
    private maxBitNumber: number | undefined;

    read(reader: BitStreamReader, readValue: (reader: BitStreamReader) => Integer): bigint {
        if (this.previous === undefined && reader.readBool()) {
            this.maxBitNumber = reader.readBits(MAX_BIT_NUMBER_BITS);
        }

        if (this.previous === undefined || this.maxBitNumber === undefined) {
            this.previous = BigInt(readValue(reader));
        } else if (this.maxBitNumber > 0) {
            this.previous += reader.readSignedBigBits(this.maxBitNumber + 1);
        }
        return this.previous;
    }

    write<T extends Integer>(writer: BitStreamWriter, value: T,
            writeValue: (writer: BitStreamWriter, value: T) => void): void {
        const current = BigInt(value);
        if (writer instanceof PackingWriter) {
            const start = writer.bitPosition;
            writeValue(writer, value);
            this.collect(current, writer.bitPosition - start);
            return;
        }

        if (this.previous === undefined) {
            this.writeDescriptor(writer);
        }
        if (this.previous === undefined || this.maxBitNumber === undefined) {
            writeValue(writer, value);
        } else if (this.maxBitNumber > 0) {
            writer.writeSignedBigBits(current - this.previous, this.maxBitNumber + 1);
        } else if (current !== this.previous) {
            throw new RangeError("Constant packed field changed between passes");
        }
        this.previous = current;
    }

    private collect(value: bigint, bitSize: number): void {
        // The first value and the packing flag have the same cost in both encodings.
        if (this.lastSample !== undefined) {
            const delta = value > this.lastSample ? value - this.lastSample : this.lastSample - value;
            if (delta > this.maxDelta) {
                this.maxDelta = delta;
            }
            this.deltaCount++;
            this.unpackedBits += bitSize;
        }
        this.lastSample = value;
    }

    private writeDescriptor(writer: BitStreamWriter): void {
        const maxBitNumber = this.maxDelta === 0n ? 0 : this.maxDelta.toString(2).length;
        const deltaWidth = maxBitNumber === 0 ? 0 : maxBitNumber + 1;
        const packed = maxBitNumber <= MAX_BIT_NUMBER_LIMIT &&
            MAX_BIT_NUMBER_BITS + this.deltaCount * deltaWidth < this.unpackedBits;
        writer.writeBool(packed);
        if (packed) {
            writer.writeBits(maxBitNumber, MAX_BIT_NUMBER_BITS);
            this.maxBitNumber = maxBitNumber;
        }
    }
}

const field = Symbol("field");

/** One context tree per array. A field starts its own sequence the first time it is present. */
export class PackingContext {
    readonly [field] = new DeltaContext();
    private readonly children = new Map<string, PackingContext>();

    child(key: string): PackingContext {
        let child = this.children.get(key);
        if (child === undefined) {
            child = new PackingContext();
            this.children.set(key, child);
        }
        return child;
    }
}

function integerCodec<T extends Integer>(convert: (value: bigint) => T, min: T, max: T,
        readValue: (reader: BitStreamReader) => T,
        writeValue: (writer: BitStreamWriter, value: T) => void): IntegerCodec<T> {
    function checkRange(value: Integer): void {
        if ((typeof value === "number" && !Number.isInteger(value)) || value < min || value > max) {
            throw new RangeError(`Expected an integer in [${min}, ${max}], got ${value}`);
        }
    }

    return {
        read(reader, context) {
            if (context === undefined) {
                return readValue(reader);
            }
            const value = context[field].read(reader, readValue);
            checkRange(value);
            return convert(value);
        },
        write(writer, value, context) {
            if (typeof value !== typeof min) {
                throw new TypeError(`Expected ${typeof min}, got ${typeof value}`);
            }
            checkRange(value);
            if (context === undefined) {
                writeValue(writer, value);
            } else {
                context[field].write(writer, value, writeValue);
            }
        }
    };
}

function checkWidth(width: number, max: number): void {
    if (!Number.isInteger(width) || width < 1 || width > max) {
        throw new RangeError(`Bit width must be an integer in [1, ${max}]`);
    }
}

export function uint(width: number): IntegerCodec<number> {
    checkWidth(width, 32);
    return integerCodec(Number, 0, 2 ** width - 1,
        reader => reader.readBits(width), (writer, value) => writer.writeBits(value, width));
}

export function int(width: number): IntegerCodec<number> {
    checkWidth(width, 32);
    const limit = 2 ** (width - 1);
    return integerCodec(Number, -limit, limit - 1,
        reader => reader.readSignedBits(width), (writer, value) => writer.writeSignedBits(value, width));
}

export function bigUInt(width: number): IntegerCodec<bigint> {
    checkWidth(width, 64);
    return integerCodec(BigInt, 0n, (1n << BigInt(width)) - 1n,
        reader => reader.readBigBits(width), (writer, value) => writer.writeBigBits(value, width));
}

export function bigInt(width: number): IntegerCodec<bigint> {
    checkWidth(width, 64);
    const limit = 1n << BigInt(width - 1);
    return integerCodec(BigInt, -limit, limit - 1n,
        reader => reader.readSignedBigBits(width), (writer, value) => writer.writeSignedBigBits(value, width));
}

export const varSize = integerCodec(Number, 0, 2 ** 31 - 1,
    reader => reader.readVarSize(), (writer, value) => writer.writeVarSize(value));
export const varInt16 = integerCodec(Number, 1 - 2 ** 14, 2 ** 14 - 1,
    reader => reader.readVarInt16(), (writer, value) => writer.writeVarInt16(value));
export const varUInt16 = integerCodec(Number, 0, 2 ** 15 - 1,
    reader => reader.readVarUInt16(), (writer, value) => writer.writeVarUInt16(value));
export const varInt32 = integerCodec(Number, 1 - 2 ** 28, 2 ** 28 - 1,
    reader => reader.readVarInt32(), (writer, value) => writer.writeVarInt32(value));
export const varUInt32 = integerCodec(Number, 0, 2 ** 29 - 1,
    reader => reader.readVarUInt32(), (writer, value) => writer.writeVarUInt32(value));
export const varInt64 = integerCodec(BigInt, 1n - 2n ** 56n, 2n ** 56n - 1n,
    reader => reader.readVarInt64(), (writer, value) => writer.writeVarInt64(value));
export const varUInt64 = integerCodec(BigInt, 0n, 2n ** 57n - 1n,
    reader => reader.readVarUInt64(), (writer, value) => writer.writeVarUInt64(value));
export const varInt = integerCodec(BigInt, -(2n ** 63n), 2n ** 63n - 1n,
    reader => reader.readVarInt(), (writer, value) => writer.writeVarInt(value));
export const varUInt = integerCodec(BigInt, 0n, 2n ** 64n - 1n,
    reader => reader.readVarUInt(), (writer, value) => writer.writeVarUInt(value));

function checkLength(length: ArrayLength, packed: boolean): void {
    if (length === "implicit") {
        if (packed) {
            throw new RangeError("Implicit arrays cannot be packed");
        }
    } else if (length !== "auto" && (!Number.isInteger(length) || length < 0 || length > 0xffff_ffff)) {
        throw new RangeError(`Invalid array length: ${length}`);
    }
}

function checkImplicitSize(size: number, expected: number | undefined): void {
    if (size <= 0 || size % 8 !== 0 || (expected !== undefined && size !== expected)) {
        throw new RangeError("Implicit array elements must have a fixed, positive size in whole bytes");
    }
}

export function readArray<T>(
    reader: BitStreamReader, length: ArrayLength, packed: boolean,
    readElement: (reader: BitStreamReader, index: number, context: PackingContext | undefined) => T
): T[] {
    checkLength(length, packed);
    const values: T[] = [];
    let count: number;
    let elementSize: number | undefined;
    if (length === "implicit") {
        if (reader.remainingBits < 8) {
            return values;
        }
        // The callback determines the fixed width. Charge its first element before measuring it.
        reader.chargeArray(1);
        const start = reader.bitPosition;
        values.push(readElement(reader, 0, undefined));
        elementSize = reader.bitPosition - start;
        checkImplicitSize(elementSize, undefined);
        count = 1 + Math.floor(reader.remainingBits / elementSize);
    } else {
        count = length === "auto" ? reader.readVarSize() : length;
    }

    reader.chargeArray(count - values.length);
    const context = packed ? new PackingContext() : undefined;
    for (let index = values.length; index < count; index++) {
        const start = reader.bitPosition;
        values.push(readElement(reader, index, context));
        if (elementSize !== undefined) {
            checkImplicitSize(reader.bitPosition - start, elementSize);
        }
    }
    return values;
}

export function writeArray<T>(
    writer: BitStreamWriter, values: readonly T[], length: ArrayLength, packed: boolean,
    writeElement: (writer: BitStreamWriter, element: T, index: number, context: PackingContext | undefined) => void
): void {
    checkLength(length, packed);
    if (length === "auto") {
        writer.writeVarSize(values.length);
    } else if (typeof length === "number" && length !== values.length) {
        throw new RangeError(`Expected array length ${length}, got ${values.length}`);
    }

    const context = packed ? new PackingContext() : undefined;
    if (packed && !(writer instanceof PackingWriter)) {
        // Each nested array has its own descriptors; only plan it during its parent's real write.
        for (const [index, element] of values.entries()) {
            writeElement(new PackingWriter(), element, index, context);
        }
    }

    let elementSize: number | undefined;
    for (const [index, element] of values.entries()) {
        const start = writer.bitPosition;
        writeElement(writer, element, index, context);
        if (length === "implicit") {
            const size = writer.bitPosition - start;
            checkImplicitSize(size, elementSize);
            elementSize = size;
        }
    }
}
