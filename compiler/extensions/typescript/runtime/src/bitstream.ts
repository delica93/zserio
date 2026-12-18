const VARINT16_MAX = 0x3fff;
const VARINT32_MAX = 0x0fffffff;
const VARUINT16_MAX = 0x7fff;
const VARUINT32_MAX = 0x1fffffff;
const VARSIZE_MAX = 0x7fffffff;

const VARINT64_MAX = (1n << 56n) - 1n;
const VARUINT64_MAX = (1n << 57n) - 1n;
const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
const UINT64_MAX = (1n << 64n) - 1n;

const BIG_POWERS_OF_TWO: readonly bigint[] = Array.from({ length: 65 }, (_, exponent) => 1n << BigInt(exponent));

const DEFAULT_MEMORY_LIMIT_MIN = 64 * 1024 * 1024;
const DEFAULT_MEMORY_LIMIT_FACTOR = 1024;
const DEFAULT_MAX_DEPTH = 256;
// memory charged for one array element: an array slot and a minimal object
const ARRAY_ELEMENT_SIZE = 24;

const UTF8_DECODE_CHUNK = 4096;

const SCRATCH = new DataView(new ArrayBuffer(8));

/** Sequence of bits, e.g. a value of the extern type. Only the first bitSize bits of the buffer are used. */
export class BitBuffer {
    readonly #buffer: Uint8Array;
    readonly #bitSize: number;

    /** The buffer is not copied. The bit size defaults to all bits of the buffer. */
    constructor(buffer: Uint8Array, bitSize?: number) {
        if (!(buffer instanceof Uint8Array)) {
            throw new TypeError("BitBuffer: Buffer must be a Uint8Array!");
        }
        const maxBitSize = buffer.length * 8;
        const size = bitSize ?? maxBitSize;
        if (!Number.isSafeInteger(size) || size < 0 || size > maxBitSize) {
            throw new RangeError(`BitBuffer: Bit size '${size}' is out of range [0, ${maxBitSize}] for the buffer!`);
        }
        this.#buffer = buffer;
        this.#bitSize = size;
    }

    get buffer(): Uint8Array {
        return this.#buffer;
    }

    get bitSize(): number {
        return this.#bitSize;
    }
}

/** Limits of a reader, both accept Infinity to switch the limit off. */
export interface BitStreamReaderOptions {
    /**
     * Memory in bytes which chargeArray() may charge, 24 bytes per array element. Defaults to the larger of
     * 64 MiB and 1024 times the byte size of the input.
     */
    readonly memoryLimit?: number;
    /** Maximum number of compounds entered by enterCompound() at the same time. Defaults to 256. */
    readonly maxDepth?: number;
}

/** Reads Zserio encoding 1.0 values from a bit stream, the most significant bit of each byte first. */
export class BitStreamReader {
    readonly #buffer: Uint8Array;
    readonly #bitSize: number;
    readonly #memoryLimit: number;
    readonly #maxDepth: number;
    #bitPosition = 0;
    #memoryUsed = 0;
    #depth = 0;

    /** The data is not copied. A bit buffer limits the stream to its bit size. */
    constructor(data: Uint8Array | BitBuffer, options: BitStreamReaderOptions = {}) {
        if (data instanceof Uint8Array) {
            this.#buffer = data;
            this.#bitSize = data.length * 8;
        } else if (data instanceof BitBuffer) {
            this.#buffer = data.buffer;
            this.#bitSize = data.bitSize;
        } else {
            throw new TypeError("BitStreamReader: Data must be a Uint8Array or a BitBuffer!");
        }

        const byteSize = Math.ceil(this.#bitSize / 8);
        const memoryLimit = options.memoryLimit ??
                Math.max(DEFAULT_MEMORY_LIMIT_MIN, DEFAULT_MEMORY_LIMIT_FACTOR * byteSize);
        this.#memoryLimit = checkLimit(memoryLimit, "memoryLimit");
        this.#maxDepth = checkLimit(options.maxDepth ?? DEFAULT_MAX_DEPTH, "maxDepth");
    }

    get bitPosition(): number {
        return this.#bitPosition;
    }

    get remainingBits(): number {
        return this.#bitSize - this.#bitPosition;
    }

    alignTo(alignment: number): void {
        checkAlignment(alignment, "BitStreamReader");
        const offset = this.#bitPosition % alignment;
        if (offset !== 0) {
            this.#require(alignment - offset);
            this.#bitPosition += alignment - offset;
        }
    }

    /** Charges the memory of an array of the given length before its elements are read. */
    chargeArray(length: number): void {
        if (!Number.isSafeInteger(length) || length < 0) {
            throw new RangeError(`BitStreamReader: Array length '${length}' is not a non-negative integer!`);
        }
        const charge = length * ARRAY_ELEMENT_SIZE;
        if (charge > this.#memoryLimit - this.#memoryUsed) {
            throw new Error(`BitStreamReader: Memory limit of ${this.#memoryLimit} bytes exceeded ` +
                    `while reading an array of length ${length}!`);
        }
        this.#memoryUsed += charge;
    }

    /** Enters one nesting level of compounds, must be paired with leaveCompound(). */
    enterCompound(): void {
        if (this.#depth >= this.#maxDepth) {
            throw new Error(`BitStreamReader: Maximum nesting depth of ${this.#maxDepth} compounds exceeded!`);
        }
        ++this.#depth;
    }

    leaveCompound(): void {
        if (this.#depth === 0) {
            throw new Error("BitStreamReader: leaveCompound() called without a matching enterCompound()!");
        }
        --this.#depth;
    }

    readBits(numBits: number): number {
        checkNumBits(numBits, 32, "BitStreamReader");
        this.#require(numBits);
        return this.#readBitsRaw(numBits);
    }

    readSignedBits(numBits: number): number {
        checkNumBits(numBits, 32, "BitStreamReader");
        this.#require(numBits);
        const shift = 32 - numBits;
        return (this.#readBitsRaw(numBits) << shift) >> shift;
    }

    readBigBits(numBits: number): bigint {
        checkNumBits(numBits, 64, "BitStreamReader");
        this.#require(numBits);
        return this.#readBigBitsRaw(numBits);
    }

    readSignedBigBits(numBits: number): bigint {
        checkNumBits(numBits, 64, "BitStreamReader");
        this.#require(numBits);
        return BigInt.asIntN(numBits, this.#readBigBitsRaw(numBits));
    }

    readBool(): boolean {
        this.#require(1);
        return this.#readBitsRaw(1) !== 0;
    }

    readFloat16(): number {
        this.#require(16);
        return fromFloat16Bits(this.#readBitsRaw(16));
    }

    readFloat32(): number {
        this.#require(32);
        SCRATCH.setUint32(0, this.#readBitsRaw(32));
        return SCRATCH.getFloat32(0);
    }

    readFloat64(): number {
        this.#require(64);
        SCRATCH.setUint32(0, this.#readBitsRaw(32));
        SCRATCH.setUint32(4, this.#readBitsRaw(32));
        return SCRATCH.getFloat64(0);
    }

    readVarInt16(): number {
        return this.#readVarNumber(2, true);
    }

    readVarInt32(): number {
        return this.#readVarNumber(4, true);
    }

    readVarUInt16(): number {
        return this.#readVarNumber(2, false);
    }

    readVarUInt32(): number {
        return this.#readVarNumber(4, false);
    }

    readVarSize(): number {
        const value = this.#readVarNumber(5, false);
        if (value > VARSIZE_MAX) {
            throw new Error(`BitStreamReader: Read value '${value}' is out of range for varsize!`);
        }
        return value;
    }

    readVarInt64(): bigint {
        return this.#readVarBigInt(8, true);
    }

    readVarUInt64(): bigint {
        return this.#readVarBigInt(8, false);
    }

    readVarInt(): bigint {
        return this.#readVarBigInt(9, true);
    }

    readVarUInt(): bigint {
        return this.#readVarBigInt(9, false);
    }

    readString(): string {
        const length = this.readVarSize();
        this.#requireLength(length, 8, "String");
        const position = this.#bitPosition;
        if ((position & 7) === 0) {
            const start = position / 8;
            const value = decodeUtf8(this.#buffer, start, start + length);
            this.#bitPosition = position + length * 8;
            return value;
        }
        const bytes = new Uint8Array(length);
        this.#readBytesRaw(bytes, length);
        return decodeUtf8(bytes, 0, length);
    }

    readBytes(): Uint8Array {
        const length = this.readVarSize();
        this.#requireLength(length, 8, "Bytes");
        const bytes = new Uint8Array(length);
        this.#readBytesRaw(bytes, length);
        return bytes;
    }

    readBitBuffer(): BitBuffer {
        const bitSize = this.readVarSize();
        this.#requireLength(bitSize, 1, "Bit buffer");
        const numBytes = Math.floor(bitSize / 8);
        const restBits = bitSize % 8;
        const bytes = new Uint8Array(Math.ceil(bitSize / 8));
        this.#readBytesRaw(bytes, numBytes);
        if (restBits > 0) {
            bytes[numBytes] = this.#readBitsRaw(restBits) << (8 - restBits);
        }
        return new BitBuffer(bytes, bitSize);
    }

    #require(numBits: number): void {
        const remainingBits = this.#bitSize - this.#bitPosition;
        if (numBits > remainingBits) {
            throw new Error(`BitStreamReader: Unexpected end of stream, ${numBits} bits required at bit position ` +
                    `${this.#bitPosition} but only ${remainingBits} bits remain!`);
        }
    }

    #requireLength(length: number, unitBits: number, what: string): void {
        const remainingBits = this.#bitSize - this.#bitPosition;
        if (length * unitBits > remainingBits) {
            throw new Error(`BitStreamReader: ${what} length ${length} exceeds the ${remainingBits} bits ` +
                    "remaining in the stream!");
        }
    }

    // reads 1 to 32 bits which have been checked to be available
    #readBitsRaw(numBits: number): number {
        const position = this.#bitPosition;
        const buffer = this.#buffer;
        let byteIndex = Math.floor(position / 8);
        const availableBits = 8 - (position & 7);
        let value = buffer[byteIndex]! & (0xff >>> (position & 7));
        this.#bitPosition = position + numBits;
        if (numBits <= availableBits) {
            return value >>> (availableBits - numBits);
        }

        let remainingBits = numBits - availableBits;
        while (remainingBits >= 8) {
            value = value * 256 + buffer[++byteIndex]!;
            remainingBits -= 8;
        }
        if (remainingBits > 0) {
            value = value * (1 << remainingBits) + (buffer[++byteIndex]! >>> (8 - remainingBits));
        }
        return value;
    }

    #readBigBitsRaw(numBits: number): bigint {
        if (numBits <= 32) {
            return BigInt(this.#readBitsRaw(numBits));
        }
        const high = this.#readBitsRaw(numBits - 32);
        const low = this.#readBitsRaw(32);
        return numBits <= 53 ? BigInt(high * 0x100000000 + low) : (BigInt(high) << 32n) | BigInt(low);
    }

    // reads count bytes which have been checked to be available
    #readBytesRaw(target: Uint8Array, count: number): void {
        const position = this.#bitPosition;
        const buffer = this.#buffer;
        const start = Math.floor(position / 8);
        const shift = position & 7;
        if (shift === 0) {
            target.set(buffer.subarray(start, start + count));
        } else {
            const carryShift = 8 - shift;
            let current = buffer[start]!;
            for (let index = 0; index < count; ++index) {
                const next = buffer[start + index + 1]!;
                target[index] = (current << shift) | (next >>> carryShift);
                current = next;
            }
        }
        this.#bitPosition = position + count * 8;
    }

    #readByte(): number {
        this.#require(8);
        return this.#readBitsRaw(8);
    }

    // reads a variable integer of up to 5 bytes, the result has at most 36 bits
    #readVarNumber(maxBytes: number, signed: boolean): number {
        let byte = this.#readByte();
        const negative = signed && (byte & 0x80) !== 0;
        let hasNext = (byte & (signed ? 0x40 : 0x80)) !== 0;
        let value = byte & (signed ? 0x3f : 0x7f);
        for (let numBytes = 2; hasNext; ++numBytes) {
            byte = this.#readByte();
            if (numBytes === maxBytes) {
                value = value * 256 + byte;
                hasNext = false;
            } else {
                value = value * 128 + (byte & 0x7f);
                hasNext = (byte & 0x80) !== 0;
            }
        }
        return negative && value !== 0 ? -value : value;
    }

    // reads a variable integer of 8 or 9 bytes
    #readVarBigInt(maxBytes: number, signed: boolean): bigint {
        let byte = this.#readByte();
        const negative = signed && (byte & 0x80) !== 0;
        let hasNext = (byte & (signed ? 0x40 : 0x80)) !== 0;
        let numBytes = 1;
        // the first 7 bytes carry at most 49 value bits, which a number holds exactly
        let head = byte & (signed ? 0x3f : 0x7f);
        while (hasNext && numBytes < 7) {
            byte = this.#readByte();
            ++numBytes;
            head = head * 128 + (byte & 0x7f);
            hasNext = (byte & 0x80) !== 0;
        }

        let value = BigInt(head);
        while (hasNext) {
            byte = this.#readByte();
            ++numBytes;
            if (numBytes === maxBytes) {
                value = (value << 8n) | BigInt(byte);
                hasNext = false;
            } else {
                value = (value << 7n) | BigInt(byte & 0x7f);
                hasNext = (byte & 0x80) !== 0;
            }
        }

        if (!negative) {
            return value;
        }
        if (value === 0n) {
            // a single byte negative zero of varint encodes the minimum int64 value
            return maxBytes === 9 && numBytes === 1 ? INT64_MIN : 0n;
        }
        return -value;
    }
}

/** Writes Zserio encoding 1.0 values to a growing bit stream, the most significant bit of each byte first. */
export class BitStreamWriter {
    #buffer = new Uint8Array(0);
    #bitPosition = 0;

    get bitPosition(): number {
        return this.#bitPosition;
    }

    alignTo(alignment: number): void {
        checkAlignment(alignment, "BitStreamWriter");
        const offset = this.#bitPosition % alignment;
        if (offset !== 0) {
            const endBitPosition = this.#bitPosition + alignment - offset;
            this.#ensureCapacity(endBitPosition);
            this.#bitPosition = endBitPosition;
        }
    }

    /** Returns a copy of the written bits, unused bits of the last byte are zero. */
    toBitBuffer(): BitBuffer {
        return new BitBuffer(this.#buffer.slice(0, Math.ceil(this.#bitPosition / 8)), this.#bitPosition);
    }

    writeBits(value: number, numBits: number): void {
        checkNumBits(numBits, 32, "BitStreamWriter");
        checkIntegerRange(value, 0, 2 ** numBits - 1, `${numBits}-bit unsigned integer`);
        this.#writeBitsRaw(value, numBits);
    }

    writeSignedBits(value: number, numBits: number): void {
        checkNumBits(numBits, 32, "BitStreamWriter");
        const limit = 2 ** (numBits - 1);
        checkIntegerRange(value, -limit, limit - 1, `${numBits}-bit signed integer`);
        this.#writeBitsRaw(value < 0 ? value + 2 * limit : value, numBits);
    }

    writeBigBits(value: bigint, numBits: number): void {
        checkNumBits(numBits, 64, "BitStreamWriter");
        checkBigIntRange(value, 0n, BIG_POWERS_OF_TWO[numBits]! - 1n, `${numBits}-bit unsigned integer`);
        this.#writeBigBitsRaw(value, numBits);
    }

    writeSignedBigBits(value: bigint, numBits: number): void {
        checkNumBits(numBits, 64, "BitStreamWriter");
        const limit = BIG_POWERS_OF_TWO[numBits - 1]!;
        checkBigIntRange(value, -limit, limit - 1n, `${numBits}-bit signed integer`);
        this.#writeBigBitsRaw(BigInt.asUintN(numBits, value), numBits);
    }

    writeBool(value: boolean): void {
        if (typeof value !== "boolean") {
            throw new TypeError(`BitStreamWriter: Value '${String(value)}' is not a boolean!`);
        }
        this.#writeBitsRaw(value ? 1 : 0, 1);
    }

    writeFloat16(value: number): void {
        checkNumber(value, "float16");
        const bits = toFloat16Bits(value);
        if (bits === undefined) {
            throw new RangeError(`BitStreamWriter: Value '${value}' is out of range for float16!`);
        }
        this.#writeBitsRaw(bits, 16);
    }

    writeFloat32(value: number): void {
        checkNumber(value, "float32");
        const bits = toFloat32Bits(value);
        if (bits === undefined) {
            throw new RangeError(`BitStreamWriter: Value '${value}' is out of range for float32!`);
        }
        this.#writeBitsRaw(bits, 32);
    }

    writeFloat64(value: number): void {
        checkNumber(value, "float64");
        let high = 0x7ff80000;
        let low = 0;
        if (!Number.isNaN(value)) {
            SCRATCH.setFloat64(0, value);
            high = SCRATCH.getUint32(0);
            low = SCRATCH.getUint32(4);
        }
        this.#writeBitsRaw(high, 32);
        this.#writeBitsRaw(low, 32);
    }

    writeVarInt16(value: number): void {
        checkIntegerRange(value, -VARINT16_MAX, VARINT16_MAX, "varint16");
        this.#writeVarNumber(Math.abs(value), value < 0, 2, true);
    }

    writeVarInt32(value: number): void {
        checkIntegerRange(value, -VARINT32_MAX, VARINT32_MAX, "varint32");
        this.#writeVarNumber(Math.abs(value), value < 0, 4, true);
    }

    writeVarUInt16(value: number): void {
        checkIntegerRange(value, 0, VARUINT16_MAX, "varuint16");
        this.#writeVarNumber(value, false, 2, false);
    }

    writeVarUInt32(value: number): void {
        checkIntegerRange(value, 0, VARUINT32_MAX, "varuint32");
        this.#writeVarNumber(value, false, 4, false);
    }

    writeVarSize(value: number): void {
        checkIntegerRange(value, 0, VARSIZE_MAX, "varsize");
        this.#writeVarNumber(value, false, 5, false);
    }

    writeVarInt64(value: bigint): void {
        checkBigIntRange(value, -VARINT64_MAX, VARINT64_MAX, "varint64");
        this.#writeVarBigInt(value < 0n ? -value : value, value < 0n, 8, true);
    }

    writeVarUInt64(value: bigint): void {
        checkBigIntRange(value, 0n, VARUINT64_MAX, "varuint64");
        this.#writeVarBigInt(value, false, 8, false);
    }

    writeVarInt(value: bigint): void {
        checkBigIntRange(value, INT64_MIN, INT64_MAX, "varint");
        if (value === INT64_MIN) {
            // encoded as a single byte negative zero
            this.#writeBitsRaw(0x80, 8);
        } else {
            this.#writeVarBigInt(value < 0n ? -value : value, value < 0n, 9, true);
        }
    }

    writeVarUInt(value: bigint): void {
        checkBigIntRange(value, 0n, UINT64_MAX, "varuint");
        this.#writeVarBigInt(value, false, 9, false);
    }

    writeString(value: string): void {
        const length = utf8Length(value, "BitStreamWriter");
        checkVarSizeLength(length, "String");
        const bytes = new Uint8Array(length);
        encodeUtf8(value, bytes);
        this.#writeVarNumber(length, false, 5, false);
        this.#writeBytesRaw(bytes, length);
    }

    writeBytes(value: Uint8Array): void {
        if (!(value instanceof Uint8Array)) {
            throw new TypeError("BitStreamWriter: Value must be a Uint8Array!");
        }
        checkVarSizeLength(value.length, "Bytes");
        this.#writeVarNumber(value.length, false, 5, false);
        this.#writeBytesRaw(value, value.length);
    }

    writeBitBuffer(value: BitBuffer): void {
        if (!(value instanceof BitBuffer)) {
            throw new TypeError("BitStreamWriter: Value must be a BitBuffer!");
        }
        const bitSize = value.bitSize;
        checkVarSizeLength(bitSize, "Bit buffer");
        this.#writeVarNumber(bitSize, false, 5, false);
        const numBytes = Math.floor(bitSize / 8);
        this.#writeBytesRaw(value.buffer, numBytes);
        const restBits = bitSize % 8;
        if (restBits > 0) {
            this.#writeBitsRaw(value.buffer[numBytes]! >>> (8 - restBits), restBits);
        }
    }

    #ensureCapacity(endBitPosition: number): void {
        const byteSize = Math.ceil(endBitPosition / 8);
        if (byteSize > this.#buffer.length) {
            const buffer = new Uint8Array(Math.max(byteSize, 2 * this.#buffer.length, 64));
            buffer.set(this.#buffer);
            this.#buffer = buffer;
        }
    }

    // writes a checked value of 1 to 32 bits, bits behind the bit position are always zero
    #writeBitsRaw(value: number, numBits: number): void {
        const position = this.#bitPosition;
        this.#ensureCapacity(position + numBits);
        const buffer = this.#buffer;
        let byteIndex = Math.floor(position / 8);
        const freeBits = 8 - (position & 7);
        if (numBits <= freeBits) {
            buffer[byteIndex] = buffer[byteIndex]! | (value << (freeBits - numBits));
        } else {
            let remainingBits = numBits - freeBits;
            buffer[byteIndex] = buffer[byteIndex]! | (value >>> remainingBits);
            while (remainingBits >= 8) {
                remainingBits -= 8;
                buffer[++byteIndex] = (value >>> remainingBits) & 0xff;
            }
            if (remainingBits > 0) {
                buffer[++byteIndex] = (value << (8 - remainingBits)) & 0xff;
            }
        }
        this.#bitPosition = position + numBits;
    }

    #writeBigBitsRaw(value: bigint, numBits: number): void {
        if (numBits <= 32) {
            this.#writeBitsRaw(Number(value), numBits);
        } else {
            this.#writeBitsRaw(Number(value >> 32n), numBits - 32);
            this.#writeBitsRaw(Number(value & 0xffffffffn), 32);
        }
    }

    #writeBytesRaw(bytes: Uint8Array, count: number): void {
        const position = this.#bitPosition;
        this.#ensureCapacity(position + count * 8);
        const buffer = this.#buffer;
        const start = Math.floor(position / 8);
        const shift = position & 7;
        if (shift === 0) {
            buffer.set(bytes.subarray(0, count), start);
        } else {
            const carryShift = 8 - shift;
            for (let index = 0; index < count; ++index) {
                const byte = bytes[index]!;
                buffer[start + index] = buffer[start + index]! | (byte >>> shift);
                buffer[start + index + 1] = (byte << carryShift) & 0xff;
            }
        }
        this.#bitPosition = position + count * 8;
    }

    // writes a variable integer whose magnitude is below 2^31
    #writeVarNumber(magnitude: number, negative: boolean, maxBytes: number, signed: boolean): void {
        let numBytes = 1;
        for (let valueBits = signed ? 6 : 7; numBytes < maxBytes && magnitude >= 2 ** valueBits; valueBits += 7) {
            ++numBytes;
        }
        for (let index = 0; index < numBytes; ++index) {
            const mask = (1 << varByteValueBits(index, numBytes, maxBytes, signed)) - 1;
            const chunk = (magnitude >>> varByteShift(index, numBytes, maxBytes)) & mask;
            this.#writeBitsRaw(varByteFlags(index, numBytes, signed, negative) | chunk, 8);
        }
    }

    #writeVarBigInt(magnitude: bigint, negative: boolean, maxBytes: number, signed: boolean): void {
        if (magnitude <= 0x7fffffffn) {
            this.#writeVarNumber(Number(magnitude), negative, maxBytes, signed);
            return;
        }
        let numBytes = 1;
        for (let valueBits = signed ? 6 : 7; numBytes < maxBytes && magnitude >= BIG_POWERS_OF_TWO[valueBits]!;
                valueBits += 7) {
            ++numBytes;
        }
        for (let index = 0; index < numBytes; ++index) {
            const mask = (1 << varByteValueBits(index, numBytes, maxBytes, signed)) - 1;
            const shift = BigInt(varByteShift(index, numBytes, maxBytes));
            const chunk = Number((magnitude >> shift) & 0xffn) & mask;
            this.#writeBitsRaw(varByteFlags(index, numBytes, signed, negative) | chunk, 8);
        }
    }
}

// the last byte of a variable integer of the maximum length carries 8 value bits and no next flag
function varByteValueBits(index: number, numBytes: number, maxBytes: number, signed: boolean): number {
    if (index === numBytes - 1 && numBytes === maxBytes) {
        return 8;
    }
    return index === 0 && signed ? 6 : 7;
}

function varByteShift(index: number, numBytes: number, maxBytes: number): number {
    if (index === numBytes - 1) {
        return 0;
    }
    return (numBytes - 1 - index) * 7 + (numBytes === maxBytes ? 1 : 0);
}

function varByteFlags(index: number, numBytes: number, signed: boolean, negative: boolean): number {
    const hasNext = index < numBytes - 1;
    if (index === 0 && signed) {
        return (negative ? 0x80 : 0) | (hasNext ? 0x40 : 0);
    }
    return hasNext ? 0x80 : 0;
}

function checkLimit(value: number, name: string): number {
    if (value !== Infinity && !(Number.isSafeInteger(value) && value >= 0)) {
        throw new RangeError(`BitStreamReader: Option ${name} '${value}' must be a non-negative integer or Infinity!`);
    }
    return value;
}

function checkAlignment(alignment: number, owner: string): void {
    if (!Number.isSafeInteger(alignment) || alignment < 1) {
        throw new RangeError(`${owner}: Alignment '${alignment}' must be a positive integer!`);
    }
}

function checkNumBits(numBits: number, maxNumBits: number, owner: string): void {
    if (!Number.isInteger(numBits) || numBits < 1 || numBits > maxNumBits) {
        throw new RangeError(`${owner}: Number of bits '${numBits}' is not in range [1, ${maxNumBits}]!`);
    }
}

function checkNumber(value: number, typeName: string): void {
    if (typeof value !== "number") {
        throw new TypeError(`BitStreamWriter: Value '${String(value)}' is not a number for ${typeName}!`);
    }
}

function checkIntegerRange(value: number, min: number, max: number, typeName: string): void {
    if (!Number.isInteger(value) || value < min || value > max) {
        checkNumber(value, typeName);
        throw new RangeError(`BitStreamWriter: Value '${value}' is out of range [${min}, ${max}] for ${typeName}!`);
    }
}

function checkBigIntRange(value: bigint, min: bigint, max: bigint, typeName: string): void {
    if (typeof value !== "bigint") {
        throw new TypeError(`BitStreamWriter: Value '${String(value)}' is not a bigint for ${typeName}!`);
    }
    if (value < min || value > max) {
        throw new RangeError(`BitStreamWriter: Value '${value}' is out of range [${min}, ${max}] for ${typeName}!`);
    }
}

function checkVarSizeLength(length: number, what: string): void {
    if (length > VARSIZE_MAX) {
        throw new RangeError(`BitStreamWriter: ${what} length ${length} exceeds the varsize maximum ${VARSIZE_MAX}!`);
    }
}

function fromFloat16Bits(bits: number): number {
    const exponent = (bits >>> 10) & 0x1f;
    const significand = bits & 0x3ff;
    let magnitude: number;
    if (exponent === 0) {
        magnitude = significand * 2 ** -24;
    } else if (exponent === 0x1f) {
        magnitude = significand === 0 ? Infinity : NaN;
    } else {
        magnitude = (significand + 1024) * 2 ** (exponent - 25);
    }
    return (bits & 0x8000) !== 0 ? -magnitude : magnitude;
}

// rounds to float32 with the canonical NaN, returns undefined when a finite value overflows float32
function toFloat32Bits(value: number): number | undefined {
    if (Number.isNaN(value)) {
        return 0x7fc00000;
    }
    SCRATCH.setFloat32(0, value);
    const bits = SCRATCH.getUint32(0);
    return (bits & 0x7fffffff) === 0x7f800000 && Number.isFinite(value) ? undefined : bits;
}

// the conversion of the C++, Java and Python runtimes: rounds to float32 first, maps float32 subnormals to zero,
// rounds the float32 significand half away from zero and keeps its bits when the exponent overflows; returns
// undefined when the value overflows float32 or the rounding carries out of 16 bits
function toFloat16Bits(value: number): number | undefined {
    const float32Bits = toFloat32Bits(value);
    if (float32Bits === undefined) {
        return undefined;
    }

    const exponent32 = (float32Bits >>> 23) & 0xff;
    const significand32 = float32Bits & 0x7fffff;
    let exponent16 = 0;
    let significand16 = significand32 >>> 13;
    let needsRounding = false;
    if (exponent32 === 0) {
        significand16 = 0;
    } else if (exponent32 === 0xff) {
        exponent16 = 0x1f;
    } else {
        const signedExponent16 = exponent32 - 127 + 15;
        if (signedExponent16 > 0x1f) {
            exponent16 = 0x1f;
        } else if (signedExponent16 <= -10) {
            significand16 = 0;
        } else if (signedExponent16 <= 0) {
            const fullSignificand32 = significand32 | 0x800000;
            const shift = 14 - signedExponent16;
            significand16 = fullSignificand32 >>> shift;
            needsRounding = ((fullSignificand32 >>> (shift - 1)) & 1) !== 0;
        } else {
            exponent16 = signedExponent16;
            needsRounding = ((significand32 >>> 12) & 1) !== 0;
        }
    }

    // the rounding may carry into the exponent and from there into the sign bit
    const bits = ((float32Bits >>> 16) & 0x8000) + (exponent16 << 10) + significand16 + (needsRounding ? 1 : 0);
    return bits <= 0xffff ? bits : undefined;
}

/** Returns the number of bytes of the UTF-8 encoding of a string, without the varsize length prefix. */
export function lengthOfString(value: string): number {
    return utf8Length(value, "lengthOfString");
}

function utf8Length(value: string, owner: string): number {
    if (typeof value !== "string") {
        throw new TypeError(`${owner}: Value '${String(value)}' is not a string!`);
    }
    let length = 0;
    for (let index = 0; index < value.length; ++index) {
        const codePoint = value.codePointAt(index)!;
        if (codePoint < 0x80) {
            length += 1;
        } else if (codePoint < 0x800) {
            length += 2;
        } else if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
            throw new RangeError(`${owner}: String contains an unpaired surrogate at index ${index}, ` +
                    "it cannot be encoded as UTF-8!");
        } else if (codePoint < 0x10000) {
            length += 3;
        } else {
            length += 4;
            ++index;
        }
    }
    return length;
}

// encodes a string which has been checked by utf8Length()
function encodeUtf8(value: string, target: Uint8Array): void {
    let position = 0;
    for (let index = 0; index < value.length; ++index) {
        const codePoint = value.codePointAt(index)!;
        if (codePoint < 0x80) {
            target[position++] = codePoint;
        } else if (codePoint < 0x800) {
            target[position++] = 0xc0 | (codePoint >>> 6);
            target[position++] = 0x80 | (codePoint & 0x3f);
        } else if (codePoint < 0x10000) {
            target[position++] = 0xe0 | (codePoint >>> 12);
            target[position++] = 0x80 | ((codePoint >>> 6) & 0x3f);
            target[position++] = 0x80 | (codePoint & 0x3f);
        } else {
            target[position++] = 0xf0 | (codePoint >>> 18);
            target[position++] = 0x80 | ((codePoint >>> 12) & 0x3f);
            target[position++] = 0x80 | ((codePoint >>> 6) & 0x3f);
            target[position++] = 0x80 | (codePoint & 0x3f);
            ++index;
        }
    }
}

// strict decoding, rejects overlong forms, surrogates, code points above U+10FFFF and truncated sequences
function decodeUtf8(bytes: Uint8Array, start: number, end: number): string {
    let result = "";
    const codeUnits: number[] = [];
    let index = start;
    while (index < end) {
        const lead = bytes[index]!;
        let codePoint = lead;
        let size = 1;
        if (lead >= 0x80) {
            let minNext = 0x80;
            let maxNext = 0xbf;
            if (lead >= 0xc2 && lead <= 0xdf) {
                size = 2;
                codePoint = lead & 0x1f;
            } else if (lead >= 0xe0 && lead <= 0xef) {
                size = 3;
                codePoint = lead & 0x0f;
                minNext = lead === 0xe0 ? 0xa0 : 0x80;
                maxNext = lead === 0xed ? 0x9f : 0xbf;
            } else if (lead >= 0xf0 && lead <= 0xf4) {
                size = 4;
                codePoint = lead & 0x07;
                minNext = lead === 0xf0 ? 0x90 : 0x80;
                maxNext = lead === 0xf4 ? 0x8f : 0xbf;
            } else {
                throw invalidUtf8(index - start);
            }
            if (index + size > end) {
                throw invalidUtf8(index - start);
            }
            for (let offset = 1; offset < size; ++offset) {
                const next = bytes[index + offset]!;
                if (next < minNext || next > maxNext) {
                    throw invalidUtf8(index - start);
                }
                codePoint = (codePoint << 6) | (next & 0x3f);
                minNext = 0x80;
                maxNext = 0xbf;
            }
        }
        index += size;

        if (codePoint >= 0x10000) {
            codePoint -= 0x10000;
            codeUnits.push(0xd800 | (codePoint >>> 10), 0xdc00 | (codePoint & 0x3ff));
        } else {
            codeUnits.push(codePoint);
        }
        if (codeUnits.length >= UTF8_DECODE_CHUNK) {
            result += String.fromCharCode(...codeUnits);
            codeUnits.length = 0;
        }
    }
    return result + String.fromCharCode(...codeUnits);
}

function invalidUtf8(offset: number): Error {
    return new Error(`BitStreamReader: String contains invalid UTF-8 at byte ${offset}!`);
}
