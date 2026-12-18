${header}
<#include "Compound.inc.ftl"/>
<#if compounds?has_content || numericTypes?has_content || aliases?values?seq_contains("$zserio.BitBuffer")>
import * as $zserio from "@zserio/runtime";
<#else>
export {};
</#if>
<#list imports as alias, path>
import * as ${alias} from "${path}";
</#list>
<#list importedAliases as path, names>
import { <#list names as alias, target>${target} as ${alias}<#sep>, </#list> } from "${path}";
export { ${names?keys?join(", ")} };
</#list>
<#list numericTypes as type>

export const ${type.name} = {
    <#list type.items as name, value>
    ${name}: ${value}<#if type.bigInt>n</#if>,
    </#list>
} as const;
    <#if type.enum>
export type ${type.name} = typeof ${type.name}[keyof typeof ${type.name}];
export const ${type.name}$codec: $zserio.${withWriterCode?then("Codec", "Decoder")}<${type.name}> = $zserio.enumCodec("${type.name}", ${type.name}, ${type.codec});
    <#else>
export type ${type.name} = ${type.bigInt?then("bigint", "number")};
export const ${type.name}$codec: $zserio.${withWriterCode?then("Codec", "Decoder")}<${type.name}> = ${type.codec};
    </#if>
</#list>
<#if constants?has_content>

    <#list constants as declaration, expression>
export const ${declaration} = ${expression};
    </#list>
</#if>
<#list compounds as type>

<@compound type/>
</#list>
<#if aliases?has_content || localAliases?has_content>

    <#list aliases as name, target>
export type ${name} = ${target};
    </#list>
    <#list localAliases as name, target>
export type ${name} = ${target};
export const ${name} = ${target};
    </#list>
</#if>
