package zserio.extension.typescript;

import java.io.File;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

import zserio.ast.ArrayInstantiation;
import zserio.ast.BitmaskType;
import zserio.ast.BooleanType;
import zserio.ast.BytesType;
import zserio.ast.CompoundType;
import zserio.ast.DynamicBitFieldInstantiation;
import zserio.ast.EnumType;
import zserio.ast.ExternType;
import zserio.ast.FixedSizeType;
import zserio.ast.FloatType;
import zserio.ast.IntegerType;
import zserio.ast.PackageName;
import zserio.ast.PackageSymbol;
import zserio.ast.StringType;
import zserio.ast.TypeInstantiation;
import zserio.ast.TypeReference;
import zserio.ast.VarIntegerType;
import zserio.ast.ZserioType;
import zserio.extension.common.ZserioExtensionException;

/** Maps schema symbols to a module's local names, collecting imports as they are referenced. */
final class TypeScriptNativeMapper
{
    TypeScriptNativeMapper(PackageName packageName)
    {
        this.packageName = packageName;
    }

    Map<String, String> getImports()
    {
        return imports;
    }

    String name(PackageSymbol symbol)
    {
        final PackageName owner = symbol.getPackage().getPackageName();
        if (packageName.equals(owner))
            return localName(symbol);

        final String alias = "$pkg$" + owner.toString("$");
        imports.computeIfAbsent(alias, key -> importPath(owner));
        return alias + "." + localName(symbol);
    }

    static String localName(PackageSymbol symbol)
    {
        final String id = symbol.getName();
        return RESERVED_NAMES.contains(id) ? "$" + id : id;
    }

    String importPath(PackageName owner)
    {
        final Path from = Paths.get(packageName.toFilesystemPath());
        final Path to = Paths.get(owner.toFilesystemPath(), "index.js");
        final String path = from.relativize(to).toString().replace(File.separatorChar, '/');
        return path.startsWith(".") ? path : "./" + path;
    }

    String typeName(TypeInstantiation instantiation)
    {
        if (instantiation instanceof ArrayInstantiation)
            return typeName(((ArrayInstantiation)instantiation).getElementTypeInstantiation()) + "[]";
        if (instantiation instanceof DynamicBitFieldInstantiation)
            return TypeScriptExpressionFormatter.isBigInt(instantiation) ? "bigint" : "number";

        return typeName(instantiation.getType());
    }

    String typeName(ZserioType type)
    {
        if (type instanceof IntegerType)
            return TypeScriptExpressionFormatter.isBigInt(type) ? "bigint" : "number";
        if (type instanceof BooleanType)
            return "boolean";
        if (type instanceof FloatType)
            return "number";
        if (type instanceof StringType)
            return "string";
        if (type instanceof BytesType)
            return "Uint8Array";
        if (type instanceof ExternType)
            return "$zserio.BitBuffer";

        return name(type);
    }

    String parameterTypeName(TypeReference reference)
    {
        final ZserioType base = reference.getBaseTypeReference().getType();
        if (base instanceof CompoundType && !((CompoundType)base).getTypeParameters().isEmpty())
            return name(base) + "$Parameter";
        return typeName(reference.getType());
    }

    String streamMethod(ZserioType type)
    {
        if (type instanceof BooleanType)
            return "Bool";
        if (type instanceof FloatType)
            return "Float" + ((FloatType)type).getBitSize();
        if (type instanceof StringType)
            return "String";
        if (type instanceof BytesType)
            return "Bytes";
        if (type instanceof ExternType)
            return "BitBuffer";
        return null;
    }

    String codec(TypeInstantiation instantiation) throws ZserioExtensionException
    {
        final ZserioType type = instantiation.getBaseType();
        if (type instanceof EnumType || type instanceof BitmaskType)
            return name(type) + "$codec";
        if (!(type instanceof IntegerType))
            return name(type);

        final boolean signed = ((IntegerType)type).isSigned();
        if (type instanceof VarIntegerType)
        {
            final int maxSize = ((VarIntegerType)type).getMaxBitSize();
            if (maxSize == 40)
                return "$zserio.varSize";
            return (signed ? "$zserio.varInt" : "$zserio.varUInt") + (maxSize == 72 ? "" : maxSize);
        }

        final String width = instantiation instanceof DynamicBitFieldInstantiation
                ? expressions.format(((DynamicBitFieldInstantiation)instantiation).getLengthExpression(), false)
                : Integer.toString(((FixedSizeType)type).getBitSize());
        final String method = TypeScriptExpressionFormatter.isBigInt(instantiation)
                ? (signed ? "bigInt" : "bigUInt")
                : (signed ? "int" : "uint");
        return "$zserio." + method + "(" + width + ")";
    }

    final TypeScriptExpressionFormatter expressions = new TypeScriptExpressionFormatter(this::name);

    private static final Set<String> RESERVED_NAMES = new HashSet<String>(Arrays.asList("arguments", "await",
            "bigint", "boolean", "break", "case", "catch", "class", "const", "continue", "debugger", "default",
            "delete", "do", "else", "enum", "eval", "export", "extends", "false", "finally", "for", "function",
            "if", "implements", "import", "in", "instanceof", "interface", "let", "new", "null", "number",
            "object", "package", "private", "protected", "public", "return", "static", "string", "super",
            "switch", "symbol", "this", "throw", "true", "try", "typeof", "undefined", "var", "void", "while",
            "with", "yield", "any", "never", "unknown", "BigInt", "Number", "Object", "Math", "Error",
            "Uint8Array"));

    private final PackageName packageName;
    private final Map<String, String> imports = new TreeMap<String, String>();
}
