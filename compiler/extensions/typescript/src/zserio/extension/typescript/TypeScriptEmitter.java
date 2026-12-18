package zserio.extension.typescript;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import zserio.ast.BitmaskType;
import zserio.ast.BitmaskValue;
import zserio.ast.ChoiceType;
import zserio.ast.CompoundType;
import zserio.ast.Constant;
import zserio.ast.EnumItem;
import zserio.ast.EnumType;
import zserio.ast.Package;
import zserio.ast.PubsubType;
import zserio.ast.ServiceType;
import zserio.ast.SqlDatabaseType;
import zserio.ast.SqlTableType;
import zserio.ast.StructureType;
import zserio.ast.Subtype;
import zserio.ast.TypeInstantiation;
import zserio.ast.UnionType;
import zserio.ast.ZserioType;
import zserio.extension.common.DefaultTreeWalker;
import zserio.extension.common.FreeMarkerUtil;
import zserio.extension.common.OutputFileManager;
import zserio.extension.common.ZserioExtensionException;
import zserio.tools.ZserioToolPrinter;

/** Emits one ES module per schema package, including its concrete template instantiations. */
final class TypeScriptEmitter extends DefaultTreeWalker
{
    TypeScriptEmitter(OutputFileManager files, String outputDir, boolean withWriterCode)
    {
        this.files = files;
        this.outputDir = outputDir;
        this.withWriterCode = withWriterCode;
    }

    @Override
    public boolean traverseTemplateInstantiations()
    {
        return true;
    }

    @Override
    public void beginPackage(Package pkg)
    {
        mapper = new TypeScriptNativeMapper(pkg.getPackageName());
        constants.clear();
        aliases.clear();
        localAliases.clear();
        importedAliases.clear();
        numericTypes.clear();
        compounds.clear();
    }

    @Override
    public void beginConst(Constant constant) throws ZserioExtensionException
    {
        final TypeInstantiation type = constant.getTypeInstantiation();
        constants.put(mapper.name(constant) + ": " + mapper.typeName(type),
                mapper.expressions.format(
                        constant.getValueExpression(), TypeScriptExpressionFormatter.isBigInt(type)));
    }

    @Override
    public void beginSubtype(Subtype subtype)
    {
        final ZserioType baseType = subtype.getBaseTypeReference().getType();
        final String name = mapper.name(subtype);
        if (!(baseType instanceof CompoundType || baseType instanceof EnumType ||
                    baseType instanceof BitmaskType))
        {
            aliases.put(name, mapper.typeName(baseType));
        }
        else if (baseType.getPackage() == subtype.getPackage())
        {
            localAliases.put(name, mapper.name(baseType));
        }
        else
        {
            // Keep a live ES binding: the target module may import this package in turn.
            final String path = mapper.importPath(baseType.getPackage().getPackageName());
            importedAliases.computeIfAbsent(path, key -> new LinkedHashMap<String, String>())
                    .put(name, TypeScriptNativeMapper.localName(baseType));
        }
    }

    @Override
    public void beginEnumeration(EnumType type) throws ZserioExtensionException
    {
        final Map<String, String> items = new LinkedHashMap<String, String>();
        for (EnumItem item : type.getItems())
            items.put(item.getName(), item.getValue().toString());
        addNumericType(type, type.getTypeInstantiation(), items, true);
    }

    @Override
    public void beginBitmask(BitmaskType type) throws ZserioExtensionException
    {
        final Map<String, String> items = new LinkedHashMap<String, String>();
        for (BitmaskValue item : type.getValues())
            items.put(item.getName(), item.getValue().toString());
        addNumericType(type, type.getTypeInstantiation(), items, false);
    }

    @Override
    public void beginStructure(StructureType type) throws ZserioExtensionException
    {
        compounds.add(new CompoundEmitterTemplateData(mapper, type));
    }

    @Override
    public void beginChoice(ChoiceType type) throws ZserioExtensionException
    {
        compounds.add(new CompoundEmitterTemplateData(mapper, type));
    }

    @Override
    public void beginUnion(UnionType type) throws ZserioExtensionException
    {
        compounds.add(new CompoundEmitterTemplateData(mapper, type));
    }

    @Override
    public void beginSqlTable(SqlTableType type)
    {
        skipNonBinaryType(type);
    }

    @Override
    public void beginSqlDatabase(SqlDatabaseType type)
    {
        skipNonBinaryType(type);
    }

    @Override
    public void beginService(ServiceType type)
    {
        skipNonBinaryType(type);
    }

    @Override
    public void beginPubsub(PubsubType type)
    {
        skipNonBinaryType(type);
    }

    @Override
    public void endPackage(Package pkg) throws ZserioExtensionException
    {
        final File file = new File(new File(outputDir, pkg.getPackageName().toFilesystemPath()), "index.ts");
        final String header = "// Generated by Zserio TypeScript " +
                TypeScriptExtensionVersion.TYPESCRIPT_EXTENSION_VERSION_STRING +
                (withWriterCode ? "" : " (read-only)") + ". Do not edit.";
        final boolean generate = !files.checkTimestamps(file) || !matchesHeader(file, header);
        if (generate)
        {
            final Map<String, Object> data = new LinkedHashMap<String, Object>();
            data.put("header", header);
            data.put("withWriterCode", withWriterCode);
            data.put("imports", mapper.getImports());
            data.put("constants", constants);
            data.put("aliases", aliases);
            data.put("localAliases", localAliases);
            data.put("importedAliases", importedAliases);
            data.put("numericTypes", numericTypes);
            data.put("compounds", compounds);
            FreeMarkerUtil.processTemplate("typescript/Package.ts.ftl", data, file, TypeScriptEmitter.class);
        }
        files.registerOutputFile(file, generate);
    }

    private void addNumericType(ZserioType type, TypeInstantiation underlying, Map<String, String> items,
            boolean isEnum) throws ZserioExtensionException
    {
        final Map<String, Object> data = new LinkedHashMap<String, Object>();
        data.put("name", mapper.name(type));
        data.put("enum", isEnum);
        data.put("bigInt", TypeScriptExpressionFormatter.isBigInt(underlying));
        data.put("codec", mapper.codec(underlying));
        data.put("items", items);
        numericTypes.add(data);
    }

    private static void skipNonBinaryType(ZserioType type)
    {
        ZserioToolPrinter.printWarning(
                type, "TypeScript does not generate non-binary type '" + type.getName() + "'.");
    }

    private static boolean matchesHeader(File file, String header) throws ZserioExtensionException
    {
        try (final BufferedReader reader = Files.newBufferedReader(file.toPath()))
        {
            return header.equals(reader.readLine());
        }
        catch (IOException e)
        {
            throw new ZserioExtensionException(e.getMessage());
        }
    }

    private final OutputFileManager files;
    private final String outputDir;
    private final boolean withWriterCode;
    private TypeScriptNativeMapper mapper;
    private final Map<String, String> constants = new LinkedHashMap<String, String>();
    private final Map<String, String> aliases = new LinkedHashMap<String, String>();
    private final Map<String, String> localAliases = new LinkedHashMap<String, String>();
    private final Map<String, Map<String, String>> importedAliases =
            new LinkedHashMap<String, Map<String, String>>();
    private final List<Map<String, Object>> numericTypes = new ArrayList<Map<String, Object>>();
    private final List<CompoundEmitterTemplateData> compounds = new ArrayList<CompoundEmitterTemplateData>();
}
