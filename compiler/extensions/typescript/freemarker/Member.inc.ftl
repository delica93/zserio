<#macro member owner field writing indent>
    <#local value = "$value." + field.name>
    <#local name = owner + "." + field.name>
    <#if (field.condition!"") == "false">
        <#if !writing && (field.isExtended || field.initializer??)>
${indent}${value} = undefined;
        </#if>
        <#return>
    </#if>
    <#if writing && field.initializer??>
${indent}if (!Object.hasOwn($value, "${field.name}")) ${value} = ${field.initializer};
    </#if>
    <#if field.isOptional>
        <#if field.condition??>
${indent}if (${field.condition}) {
        <#elseif writing>
${indent}$writer.writeBool(${value} !== undefined);
${indent}if (${value} !== undefined) {
        <#else>
${indent}if ($reader.readBool()) {
        </#if>
        <@present_member name, value, field, writing, indent + "    "/>
        <#if !writing && (field.isExtended || field.initializer??)>
${indent}} else {
${indent}    ${value} = undefined;
        </#if>
${indent}}
    <#else>
        <@present_member name, value, field, writing, indent/>
    </#if>
</#macro>

<#macro present_member name value field writing indent>
    <#if writing && (!field.isOptional || field.condition??)>
${indent}if (${value} === undefined) throw new Error("Missing field ${name}");
    </#if>
    <#if field.alignment??>
${indent}${writing?then("$writer", "$reader")}.alignTo(${field.alignment});
    </#if>
    <#if field.offset?? && !field.indexed>
        <@align_offset name, field, writing, indent/>
    </#if>
    <#if writing>
        <@constraint name, field, indent/>
    </#if>
    <#if field.length??>
        <#if writing>
${indent}$zserio.writeArray($writer, ${value}, ${field.length}, ${field.packed}, ($writer, $element, _$index, _$elementContext) => {
        <#else>
${indent}${value} = $zserio.readArray($reader, ${field.length}, ${field.packed}, ($reader, _$index, _$elementContext) => {
        </#if>
        <#if field.indexed>
            <@align_offset name, field, writing, indent + "    "/>
        </#if>
${indent}    <#if !writing>return </#if><@element field, writing, "$element"/>;
${indent}});
    <#else>
${indent}<#if !writing>${value} = </#if><@element field, writing, value/>;
    </#if>
    <#if !writing>
        <@constraint name, field, indent/>
    </#if>
</#macro>

<#macro constraint name field indent>
    <#if field.constraint??>
${indent}if (!(${field.constraint})) throw new Error("Constraint violated for ${name}");
    </#if>
</#macro>

<#macro align_offset name field writing indent>
${indent}$zserio.alignToOffset(${writing?then("$writer", "$reader")}, ${field.offset}, "${name}"<#if writing>, $position => { ${field.offset} = <#if field.bigOffset>BigInt($position)<#else>$position</#if>; }</#if>);
</#macro>

<#macro element field writing value>
    <#if field.streamMethod??>
        <#if writing>
            $writer.write${field.streamMethod}(${value})<#t>
        <#else>
            $reader.read${field.streamMethod}()<#t>
        </#if>
    <#else>
        ${field.codec}.<#if writing>write($writer, ${value}<#else>read($reader</#if><#t>
        <#list field.arguments as argument>, ${argument}</#list>, ${field.context})<#t>
    </#if>
</#macro>
