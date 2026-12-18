package zserio.extension.typescript;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import zserio.ast.ArrayInstantiation;
import zserio.ast.ChoiceCase;
import zserio.ast.ChoiceCaseExpression;
import zserio.ast.ChoiceType;
import zserio.ast.CompoundType;
import zserio.ast.Expression;
import zserio.ast.Field;
import zserio.ast.Parameter;
import zserio.ast.ParameterizedTypeInstantiation;
import zserio.ast.ParameterizedTypeInstantiation.InstantiatedParameter;
import zserio.ast.TypeInstantiation;
import zserio.ast.UnionType;
import zserio.ast.ZserioType;
import zserio.extension.common.ZserioExtensionException;

/** Shared template model for structures, choices and unions. */
public final class CompoundEmitterTemplateData
{
    CompoundEmitterTemplateData(TypeScriptNativeMapper mapper, CompoundType type)
            throws ZserioExtensionException
    {
        name = mapper.name(type);
        hasOffsets = containsOffsets(type);
        isUnion = type instanceof UnionType;
        for (Parameter parameter : type.getTypeParameters())
            parameters.put(parameter.getName(), mapper.parameterTypeName(parameter.getTypeReference()));

        for (Field field : type.getFields())
        {
            final Member member = new Member(mapper, type, field, fields.size());
            fields.put(field, member);
            if (isUnion)
                branches.add(
                        new Branch(Collections.singletonList(Integer.toString(member.getIndex())), member));
        }

        if (type instanceof ChoiceType)
        {
            final ChoiceType choice = (ChoiceType)type;
            final Expression expression = choice.getSelectorExpression();
            final boolean bigInt = expression.needsBigInteger() ||
                    TypeScriptExpressionFormatter.isBigInt(expression.getExprZserioType());
            selector = mapper.expressions.format(expression, bigInt);
            for (ChoiceCase choiceCase : choice.getChoiceCases())
            {
                final List<String> labels = new ArrayList<String>();
                for (ChoiceCaseExpression label : choiceCase.getExpressions())
                    labels.add(mapper.expressions.format(label.getExpression(), bigInt));
                branches.add(new Branch(labels, fields.get(choiceCase.getField())));
            }
            if (choice.getChoiceDefault() != null)
            {
                defaultBranch =
                        new Branch(Collections.emptyList(), fields.get(choice.getChoiceDefault().getField()));
            }
        }
    }

    public String getName()
    {
        return name;
    }

    public boolean getHasOffsets()
    {
        return hasOffsets;
    }

    public Map<String, String> getParameters()
    {
        return parameters;
    }

    public Collection<Member> getFields()
    {
        return fields.values();
    }

    public boolean getIsUnion()
    {
        return isUnion;
    }

    public String getSelector()
    {
        return selector;
    }

    public List<Branch> getBranches()
    {
        return branches;
    }

    public Branch getDefaultBranch()
    {
        return defaultBranch;
    }

    public static final class Branch
    {
        Branch(List<String> labels, Member member)
        {
            this.labels = labels;
            this.member = member;
        }

        public List<String> getLabels()
        {
            return labels;
        }

        public Member getMember()
        {
            return member;
        }

        private final List<String> labels;
        private final Member member;
    }

    public static final class Member
    {
        Member(TypeScriptNativeMapper mapper, CompoundType owner, Field field, int index)
                throws ZserioExtensionException
        {
            this.field = field;
            this.index = index;
            final TypeInstantiation type = field.getTypeInstantiation();
            typeName = mapper.typeName(type);
            final TypeInstantiation element = elementType(type);
            streamMethod = mapper.streamMethod(element.getBaseType());
            codec = streamMethod == null ? mapper.codec(element) : null;
            if (element instanceof ParameterizedTypeInstantiation)
            {
                for (InstantiatedParameter parameter :
                        ((ParameterizedTypeInstantiation)element).getInstantiatedParameters())
                {
                    final ZserioType target =
                            parameter.getParameter().getTypeReference().getBaseTypeReference().getType();
                    arguments.add(mapper.expressions.formatArgument(parameter.getArgumentExpression(), target));
                }
            }

            if (type instanceof ArrayInstantiation)
            {
                final ArrayInstantiation array = (ArrayInstantiation)type;
                length = array.getLengthExpression() != null
                        ? mapper.expressions.format(array.getLengthExpression(), false)
                        : (array.isImplicit() ? "\"implicit\"" : "\"auto\"");
                packed =
                        !field.isPackable() ? "false" : (array.isPacked() ? "true" : "_$context !== undefined");
                context = "_$elementContext";
            }
            else if (!field.isPackable())
            {
                context = "undefined";
            }
            else
            {
                context = element.getBaseType() == owner
                        ? "_$context"
                        : "_$context?.child(\"" + field.getName() + "\")";
            }

            final TypeScriptExpressionFormatter expressions = mapper.expressions;
            if (field.getInitializerExpr() != null)
            {
                initializer = expressions.format(
                        field.getInitializerExpr(), TypeScriptExpressionFormatter.isBigInt(type));
            }
            if (field.getAlignmentExpr() != null)
                alignment = expressions.format(field.getAlignmentExpr(), false);
            if (field.getOptionalClauseExpr() != null)
                condition = expressions.format(field.getOptionalClauseExpr());
            if (field.getConstraintExpr() != null)
                constraint = expressions.format(field.getConstraintExpr());
            if (field.getOffsetExpr() != null)
            {
                final Expression expression = field.getOffsetExpr();
                offset = expressions.format(expression);
                indexed = expression.containsIndex();
                bigOffset = TypeScriptExpressionFormatter.isBigInt(expression.getExprZserioType());
            }
        }

        public String getName()
        {
            return field.getName();
        }

        public int getIndex()
        {
            return index;
        }

        public String getTypeName()
        {
            return typeName;
        }

        public boolean getIsOptional()
        {
            return field.isOptional();
        }

        public boolean getIsExtended()
        {
            return field.isExtended();
        }

        public String getStreamMethod()
        {
            return streamMethod;
        }

        public String getCodec()
        {
            return codec;
        }

        public List<String> getArguments()
        {
            return arguments;
        }

        public String getLength()
        {
            return length;
        }

        public String getPacked()
        {
            return packed;
        }

        public String getContext()
        {
            return context;
        }

        public String getInitializer()
        {
            return initializer;
        }

        public String getCondition()
        {
            return condition;
        }

        public String getConstraint()
        {
            return constraint;
        }

        public String getAlignment()
        {
            return alignment;
        }

        public String getOffset()
        {
            return offset;
        }

        public boolean getIndexed()
        {
            return indexed;
        }

        public boolean getBigOffset()
        {
            return bigOffset;
        }

        private final Field field;
        private final int index;
        private final String typeName;
        private final String streamMethod;
        private final String codec;
        private final List<String> arguments = new ArrayList<String>();
        private final String context;
        private String length;
        private String packed;
        private String initializer;
        private String condition;
        private String constraint;
        private String alignment;
        private String offset;
        private boolean indexed;
        private boolean bigOffset;
    }

    private static TypeInstantiation elementType(TypeInstantiation type)
    {
        return type instanceof ArrayInstantiation
                ? ((ArrayInstantiation)type).getElementTypeInstantiation()
                : type;
    }

    private static boolean containsOffsets(CompoundType type)
    {
        for (Field field : type.getFields())
        {
            if (field.getOffsetExpr() != null)
                return true;
            final ZserioType child = elementType(field.getTypeInstantiation()).getBaseType();
            if (child instanceof CompoundType && child != type && containsOffsets((CompoundType)child))
                return true;
        }
        return false;
    }

    private final String name;
    private final boolean hasOffsets;
    private final boolean isUnion;
    private final Map<String, String> parameters = new LinkedHashMap<String, String>();
    private final Map<Field, Member> fields = new LinkedHashMap<Field, Member>();
    private final List<Branch> branches = new ArrayList<Branch>();
    private String selector;
    private Branch defaultBranch;
}
