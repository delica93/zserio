import { type BitBuffer, BitStreamReader, BitStreamWriter } from "./bitstream.js";
import { type PackingContext, PackingWriter } from "./packing.js";

export * from "./bitstream.js";
export * from "./packing.js";

export interface Decoder<T, P extends unknown[] = []> {
    read(reader: BitStreamReader, ...args: [...P, context?: PackingContext | undefined]): T;
}

export interface Codec<T, P extends unknown[] = []> extends Decoder<T, P> {
    readonly hasOffsets?: boolean;
    write(writer: BitStreamWriter, value: T, ...args: [...P, context?: PackingContext | undefined]): void;
}

/** Encode a value and retain the exact bit length, including for non-byte-aligned schemas. */
export function serialize<T, P extends unknown[]>(
    codec: Codec<T, P>, value: NoInfer<T>, ...parameters: NoInfer<P>
): BitBuffer {
    // Offset slots precede their targets and have fixed widths. Determine their final values first.
    if (codec.hasOffsets) {
        codec.write(new OffsetWriter(), value, ...parameters, undefined);
    }
    const writer = new BitStreamWriter();
    codec.write(writer, value, ...parameters, undefined);
    return writer.toBitBuffer();
}

/** Decode a value from a bit buffer or a byte-aligned input. */
export function deserialize<T, P extends unknown[]>(
    codec: Decoder<T, P>, data: BitBuffer | Uint8Array, ...parameters: NoInfer<P>
): T {
    return codec.read(new BitStreamReader(data), ...parameters, undefined);
}

export function enumCodec<N extends number | bigint, V extends N>(
    name: string, items: Readonly<Record<string, V>>, base: Codec<N>
): Codec<V> {
    const values = new Set<N>(Object.values(items));
    function validate(value: N): asserts value is V {
        if (!values.has(value)) {
            throw new RangeError(`Unknown value ${value} for enum ${name}`);
        }
    }

    return {
        read(reader, context) {
            const value = base.read(reader, context);
            validate(value);
            return value;
        },
        write(writer, value, context) {
            validate(value);
            base.write(writer, value, context);
        },
    };
}

export function selectedField<T extends object>(value: T, fields: (keyof T)[], name: string): number {
    let tag = -1;
    for (const [index, field] of fields.entries()) {
        if (Object.hasOwn(value, field) && value[field] !== undefined) {
            if (tag !== -1) {
                throw new Error(`Multiple fields selected in ${name}`);
            }
            tag = index;
        }
    }
    return tag;
}

export function getParameter<P extends object, K extends keyof P>(
    value: { readonly $parameters: P }, name: K
): P[K] {
    if (!value.$parameters || !Object.hasOwn(value.$parameters, name)) {
        throw new Error(`Missing argument ${String(name)} on a parameterized object`);
    }
    return value.$parameters[name];
}

export function hasExtendedField(reader: BitStreamReader): boolean {
    const padding = (8 - reader.bitPosition % 8) % 8;
    return reader.remainingBits > padding;
}

class OffsetWriter extends BitStreamWriter {}

export function alignToOffset(
    stream: BitStreamReader | BitStreamWriter, offset: number | bigint, field: string,
    initialize?: (position: number) => void
): void {
    stream.alignTo(8);
    if (stream instanceof PackingWriter) {
        return;
    }
    const position = stream.bitPosition / 8;
    if (stream instanceof OffsetWriter && initialize && offset !== undefined) {
        initialize(position);
    } else if (Number(offset) !== position) {
        throw new RangeError(`Wrong offset for ${field}: expected ${position}, got ${offset}`);
    }
}

export function numBits(numValues: number | bigint): number {
    const count = BigInt(numValues);
    if (count < 0n) {
        throw new RangeError("Negative number of values in numbits");
    }
    return count === 0n ? 0 : (count - 1n).toString(2).length;
}

export function div(dividend: number, divisor: number): number {
    if (divisor === 0) {
        throw new RangeError("Division by zero in an expression");
    }
    return Math.trunc(dividend / divisor);
}

export function mod(dividend: number, divisor: number): number {
    if (divisor === 0) {
        throw new RangeError("Modulo by zero in an expression");
    }
    return dividend % divisor;
}
