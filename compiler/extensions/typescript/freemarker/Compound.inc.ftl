<#include "Member.inc.ftl"/>

<#macro compound type>
<#local variant = type.isUnion || type.selector??>
export interface ${type.name} {
    <#list type.fields as field>
        <#local optional = variant || field.isOptional || field.isExtended || field.initializer??>
    ${field.name}<#if optional>?</#if>: ${field.typeName}<#if field.isOptional && (field.isExtended || field.initializer??)> | undefined</#if>;
    </#list>
}
    <#if type.parameters?has_content>

export interface ${type.name}$Parameter extends ${type.name} {
    readonly $parameters: {
        <#list type.parameters as name, paramType>
        ${name}: ${paramType};
        </#list>
    };
}
    </#if>

export const ${type.name}: $zserio.${withWriterCode?then("Codec", "Decoder")}<${type.name}<#if type.parameters?has_content>, [${type.parameters?values?join(", ")}]</#if>> = {
    <#if withWriterCode && type.hasOffsets>
    hasOffsets: true,
    </#if>
    read($reader, <#list type.parameters as name, paramType>_$p_${name}, </#list>_$context) {
        $reader.enterCompound();
        try {
            const $value = {} as ${type.name};
    <@body type, false, "            "/>
            return $value;
        } finally {
            $reader.leaveCompound();
        }
    },
    <#if withWriterCode>
        <#if type.fields?has_content>
    write($writer, $value, <#list type.parameters as name, paramType>_$p_${name}, </#list>_$context) {
            <@body type, true, "        "/>
    },
        <#else>
    write() {},
        </#if>
    </#if>
};
</#macro>

<#macro body type writing indent>
    <#if !type.fields?has_content>
        <#return>
    <#elseif type.isUnion || type.selector??>
        <#if writing>
${indent}const $tag = $zserio.selectedField($value, [<#list type.fields as field>"${field.name}"<#sep>, </#list>], "${type.name}");
        </#if>
        <#if type.isUnion>
            <#if writing>
${indent}if ($tag === -1) throw new Error("No field selected in union ${type.name}");
${indent}$zserio.varSize.write($writer, $tag, _$context?.child("$tag"));
            <#else>
${indent}const $tag = $zserio.varSize.read($reader, _$context?.child("$tag"));
            </#if>
        </#if>
${indent}switch (${type.selector!"$tag"}) {
        <#list type.branches as branch>
            <#list branch.labels as label>
${indent}    case ${label}:
            </#list>
            <@branch_body type, branch, writing, indent + "        "/>
        </#list>
${indent}    default:
        <#if type.defaultBranch??>
            <@branch_body type, type.defaultBranch, writing, indent + "        "/>
        <#else>
${indent}        throw new Error("No matching branch in ${type.name}");
        </#if>
${indent}}
    <#else>
        <#local previous = "">
        <#list type.fields as field>
            <#if field.isExtended>
                <#if writing>
${indent}if (Object.hasOwn($value, "${field.name}")) {
                    <#if previous?has_content>
${indent}    if (!Object.hasOwn($value, "${previous}")) throw new Error("Missing extended field ${type.name}.${previous}");
                    </#if>
${indent}    $writer.alignTo(8);
                <#else>
${indent}if ($zserio.hasExtendedField($reader)) {
${indent}    $reader.alignTo(8);
                </#if>
                <@member type.name, field, writing, indent + "    "/>
${indent}}
                <#local previous = field.name>
            <#else>
                <@member type.name, field, writing, indent/>
            </#if>
        </#list>
    </#if>
</#macro>

<#macro branch_body type branch writing indent>
    <#if writing && !type.isUnion>
${indent}if ($tag !== ${(branch.member.index)!-1}) throw new Error("Incorrect field selected in choice ${type.name}");
    </#if>
    <#if branch.member??>
        <@member type.name, branch.member, writing, indent/>
    </#if>
${indent}break;
</#macro>
