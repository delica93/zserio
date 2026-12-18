package zserio.extension.typescript;

import org.apache.commons.cli.Option;
import org.apache.commons.cli.Options;

import zserio.ast.Root;
import zserio.extension.common.CompatibilityChecker;
import zserio.extension.common.OutputFileManager;
import zserio.extension.common.ReservedKeywordsClashChecker;
import zserio.extension.common.ZserioExtensionException;
import zserio.tools.Extension;
import zserio.tools.ExtensionParameters;

/** Generates TypeScript modules for the Zserio binary encoding. */
public final class TypeScriptExtension implements Extension
{
    @Override
    public String getName()
    {
        return "TypeScript Generator";
    }

    @Override
    public String getExtensionVersion()
    {
        return TypeScriptExtensionVersion.TYPESCRIPT_EXTENSION_VERSION_STRING + " (BIN " +
                TypeScriptExtensionVersion.BIN_VERSION_STRING + ")";
    }

    @Override
    public String getZserioVersion()
    {
        return TypeScriptExtensionVersion.EXPECTED_ZSERIO_VERSION_STRING;
    }

    @Override
    public void registerOptions(Options options)
    {
        final Option option = new Option(OPTION_TYPESCRIPT, true, "generate TypeScript sources");
        option.setArgName("outputDir");
        options.addOption(option);
    }

    @Override
    public boolean isEnabled(ExtensionParameters parameters)
    {
        return parameters.argumentExists(OPTION_TYPESCRIPT);
    }

    @Override
    public void check(Root root, ExtensionParameters parameters) throws ZserioExtensionException
    {
        if (isEnabled(parameters))
        {
            root.walk(new CompatibilityChecker());
            root.walk(new ReservedKeywordsClashChecker("TypeScript", new String[] {"__proto__"}));
        }
    }

    @Override
    public void process(Root root, ExtensionParameters parameters) throws ZserioExtensionException
    {
        final OutputFileManager files = new OutputFileManager(parameters);
        root.walk(new TypeScriptEmitter(
                files, parameters.getCommandLineArg(OPTION_TYPESCRIPT), parameters.getWithWriterCode()));
        files.printReport();
    }

    private static final String OPTION_TYPESCRIPT = "typescript";
}
