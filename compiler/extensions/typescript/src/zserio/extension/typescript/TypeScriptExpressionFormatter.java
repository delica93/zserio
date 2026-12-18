package zserio.extension.typescript;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.util.List;

import zserio.antlr.ZserioParser;
import zserio.ast.ArrayInstantiation;
import zserio.ast.AstNode;
import zserio.ast.BitmaskType;
import zserio.ast.BitmaskValue;
import zserio.ast.BooleanType;
import zserio.ast.BytesType;
import zserio.ast.ChoiceType;
import zserio.ast.CompoundType;
import zserio.ast.Constant;
import zserio.ast.DynamicBitFieldInstantiation;
import zserio.ast.DynamicBitFieldType;
import zserio.ast.EnumItem;
import zserio.ast.EnumType;
import zserio.ast.Expression;
import zserio.ast.ExternType;
import zserio.ast.Field;
import zserio.ast.FixedSizeType;
import zserio.ast.FloatType;
import zserio.ast.Function;
import zserio.ast.InstantiateType;
import zserio.ast.IntegerType;
import zserio.ast.PackageSymbol;
import zserio.ast.Parameter;
import zserio.ast.ParameterizedTypeInstantiation;
import zserio.ast.StringType;
import zserio.ast.Subtype;
import zserio.ast.TypeInstantiation;
import zserio.ast.UnionType;
import zserio.ast.VarIntegerType;
import zserio.ast.ZserioType;
import zserio.extension.common.ZserioExtensionException;

/**
 * Formats resolved Zserio expressions as TypeScript expressions.
 *
 * <p>The formatted object is {@code $value}, its parameters are {@code _$p_<name>}, the array index is
 * {@code _$index} and runtime helpers are accessed through {@code $zserio}. Integers are numbers or bigints
 * according to {@link #isBigInt(TypeInstantiation)}. Number arithmetic is used only when every intermediate
 * value is exact, otherwise the operation is evaluated with bigints. Constants, enumeration items and bitmask
 * values are folded or inlined, functions are inlined and parameters of nested objects are replaced by
 * the arguments of their instantiations.</p>
 *
 * <p>Used runtime helpers:</p>
 * <ul>
 * <li>{@code $zserio.numBits(value: number | bigint): number}</li>
 * <li>{@code $zserio.div(dividend: number, divisor: number): number}, truncating, throws for zero</li>
 * <li>{@code $zserio.mod(dividend: number, divisor: number): number}, sign of dividend, throws for zero</li>
 * <li>{@code $zserio.lengthOfString(value: string): number}, length in UTF-8 bytes</li>
 * <li>{@code $zserio.getParameter(receiver, "name")}, parameter of an object received as a parameter</li>
 * </ul>
 */
public final class TypeScriptExpressionFormatter
{
    /**
     * Constructor.
     *
     * @param name Gives the TypeScript name of a package symbol which cannot be folded.
     */
    public TypeScriptExpressionFormatter(java.util.function.Function<PackageSymbol, String> name)
    {
        this.name = name;
    }

    /**
     * Formats an expression without any conversion.
     *
     * A field, an array element or a parameter of an object is a valid assignment target, e.g. for offsets.
     *
     * @param expr Expression to format.
     *
     * @return TypeScript expression.
     *
     * @throws ZserioExtensionException When the expression is not supported.
     */
    public String format(Expression expr) throws ZserioExtensionException
    {
        depth = 0;
        return emit(expr, TOP_FRAME).code;
    }

    /**
     * Formats an expression and converts an integer value to the required representation.
     *
     * Enumeration and bitmask values are integers. Other values are not converted.
     *
     * @param expr   Expression to format.
     * @param bigInt True when an integer must be bigint, false when it must be number.
     *
     * @return TypeScript expression.
     *
     * @throws ZserioExtensionException When the expression is not supported.
     */
    public String format(Expression expr, boolean bigInt) throws ZserioExtensionException
    {
        depth = 0;
        final Value value = emit(expr, TOP_FRAME);
        if (value.kind != Kind.INTEGER)
            return value.code;

        return (bigInt ? toBigInt(value) : toNumber(value)).code;
    }

    /**
     * Formats an argument of a parameterized type instantiation.
     *
     * An object of a parameterized compound type gets the arguments of its own instantiation in
     * {@code $parameters}, a received parameter already has them and it is passed directly. Other arguments
     * are formatted as by {@link #format(Expression, boolean)}.
     *
     * @param expr   Argument expression.
     * @param target Type of the parameter.
     *
     * @return TypeScript expression.
     *
     * @throws ZserioExtensionException When the expression is not supported.
     */
    public String formatArgument(Expression expr, ZserioType target) throws ZserioExtensionException
    {
        depth = 0;
        return formatArgument(emit(expr, TOP_FRAME), target, expr);
    }

    /**
     * Checks whether values of the given type instantiation are represented as bigint.
     *
     * Arrays are checked according to their elements.
     *
     * @param instantiation Type instantiation to check.
     *
     * @return True for bigint, false for number or a non-integer type.
     */
    public static boolean isBigInt(TypeInstantiation instantiation)
    {
        if (instantiation instanceof ArrayInstantiation)
            return isBigInt(((ArrayInstantiation)instantiation).getElementTypeInstantiation());

        if (instantiation instanceof DynamicBitFieldInstantiation)
            return ((DynamicBitFieldInstantiation)instantiation).getMaxBitSize() > NUMBER_MAX_BIT_SIZE;

        return isBigInt(instantiation.getBaseType());
    }

    /**
     * Checks whether values of the given type are represented as bigint.
     *
     * Integers wider than 32 bits, varint64, varuint64, varint and varuint are bigints, other integers
     * including varsize are numbers. Enumerations and bitmasks use their underlying types. A dynamic bit field
     * without its instantiation can have 64 bits.
     *
     * @param baseType Type to check, subtypes are resolved.
     *
     * @return True for bigint, false for number or a non-integer type.
     */
    public static boolean isBigInt(ZserioType baseType)
    {
        final ZserioType type = resolveBaseType(baseType);
        if (type instanceof EnumType)
            return isBigInt(((EnumType)type).getTypeInstantiation());
        if (type instanceof BitmaskType)
            return isBigInt(((BitmaskType)type).getTypeInstantiation());
        if (type instanceof VarIntegerType)
            return ((VarIntegerType)type).getMaxBitSize() > VARSIZE_MAX_BIT_SIZE;
        if (type instanceof DynamicBitFieldType)
            return true;
        if (type instanceof IntegerType && type instanceof FixedSizeType)
            return ((FixedSizeType)type).getBitSize() > NUMBER_MAX_BIT_SIZE;

        return false;
    }

    private String formatArgument(Value value, ZserioType target, Expression expr)
            throws ZserioExtensionException
    {
        if (value.kind == Kind.INTEGER)
            return (isBigInt(target) ? toBigInt(value) : toNumber(value)).code;

        final ZserioType baseType = resolveBaseType(target);
        if (value.kind != Kind.COMPOUND || value.frame.parameters.kind == SourceKind.STORED ||
                !(baseType instanceof CompoundType) || ((CompoundType)baseType).getTypeParameters().isEmpty())
        {
            return value.code;
        }

        final StringBuilder code =
                new StringBuilder("{ ...").append(value.frame.object).append(", $parameters: { ");
        String separator = "";
        for (Parameter parameter : ((CompoundType)baseType).getTypeParameters())
        {
            final Value argument = emitParameter(parameter, value.frame, expr);
            code.append(separator).append(parameter.getName()).append(": ");
            code.append(formatArgument(argument, parameter.getTypeReference().getType(), expr));
            separator = ", ";
        }

        return code.append(" } }").toString();
    }

    private Value emit(Expression expr, Frame frame) throws ZserioExtensionException
    {
        if (depth >= MAX_DEPTH)
            throw error(expr, "Expression is nested too deeply!");

        depth++;
        try
        {
            return emitExpression(expr, frame);
        }
        finally
        {
            depth--;
        }
    }

    private Value emitExpression(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final Expression.ExpressionType exprType = expr.getExprType();
        if (exprType == Expression.ExpressionType.TEMPLATE_PARAMETER_TYPE ||
                exprType == Expression.ExpressionType.TEMPLATE_PARAMETER_VALUE)
        {
            throw error(expr, "Expressions of templates can be formatted only in template instantiations!");
        }

        switch (expr.getType())
        {
        case ZserioParser.LPAREN:
            return emit(expr.op1(), frame);

        case ZserioParser.DECIMAL_LITERAL:
            return literal(expr.getText(), 10);

        case ZserioParser.HEXADECIMAL_LITERAL:
            return literal(expr.getText(), 16);

        case ZserioParser.OCTAL_LITERAL:
            return literal(expr.getText(), 8);

        case ZserioParser.BINARY_LITERAL:
            return literal(expr.getText(), 2);

        case ZserioParser.BOOL_LITERAL:
            return booleanConstant(expr.getText().equals("true"));

        case ZserioParser.STRING_LITERAL:
            return stringConstant(unescapeString(expr));

        case ZserioParser.FLOAT_LITERAL:
        case ZserioParser.DOUBLE_LITERAL:
            return Value.simple(Kind.FLOAT, formatFloatLiteral(expr.getText()), PRECEDENCE_PRIMARY);

        case ZserioParser.INDEX:
            return (frame.index != null) ? frame.index : INDEX_VALUE;

        case ZserioParser.ID:
            return emitIdentifier(expr, frame);

        case ZserioParser.DOT:
            return emitMemberAccess(expr, frame);

        case ZserioParser.LBRACKET:
            return emitArrayElement(expr, frame);

        case ZserioParser.RPAREN:
            return emitFunctionCall(expr, frame);

        case ZserioParser.LENGTHOF:
            return emitLengthOf(expr, frame);

        case ZserioParser.VALUEOF:
            return integerOperand(expr.op1(), frame);

        case ZserioParser.NUMBITS:
            return emitNumBits(expr, frame);

        case ZserioParser.ISSET:
            return emitIsSet(expr, frame);

        case ZserioParser.PLUS:
        case ZserioParser.MINUS:
            return (expr.op2() == null) ? emitUnaryPlusMinus(expr, frame) : emitArithmetic(expr, frame);

        case ZserioParser.MULTIPLY:
        case ZserioParser.DIVIDE:
        case ZserioParser.MODULO:
            return emitArithmetic(expr, frame);

        case ZserioParser.LSHIFT:
        case ZserioParser.RSHIFT:
        case ZserioParser.AND:
        case ZserioParser.OR:
        case ZserioParser.XOR:
            return emitIntegerBinary(
                    expr.getType(), integerOperand(expr.op1(), frame), integerOperand(expr.op2(), frame));

        case ZserioParser.TILDE:
            return emitBitwiseNot(expr, frame);

        case ZserioParser.BANG:
            return emitLogicalNot(expr, frame);

        case ZserioParser.EQ:
        case ZserioParser.NE:
        case ZserioParser.LT:
        case ZserioParser.LE:
        case ZserioParser.GT:
        case ZserioParser.GE:
            return emitComparison(expr.getType(), emit(expr.op1(), frame), emit(expr.op2(), frame), expr);

        case ZserioParser.LOGICAL_AND:
        case ZserioParser.LOGICAL_OR:
            return emitLogical(expr, frame);

        case ZserioParser.QUESTIONMARK:
            return emitConditional(expr, frame);

        default:
            throw error(expr, "Unsupported expression '" + expr.getText() + "'!");
        }
    }

    private Value emitIdentifier(Expression expr, Frame frame) throws ZserioExtensionException
    {
        if (expr.isExplicitVariable())
            throw error(expr, "Explicit parameters are not supported!");

        final AstNode symbol = expr.getExprSymbolObject();
        if (symbol instanceof Field)
            return emitField(frame.object, (Field)symbol, expr.getExprOwner(), frame, expr);
        if (symbol instanceof Parameter)
            return emitParameter((Parameter)symbol, frame, expr);
        if (symbol instanceof Constant)
            return emitConstant((Constant)symbol, expr);
        if (symbol instanceof EnumItem)
            return emitEnumItem((EnumItem)symbol, expr.getExprZserioType(), expr);
        if (symbol instanceof BitmaskValue)
            return emitBitmaskValue((BitmaskValue)symbol, expr.getExprZserioType(), expr);
        if (symbol instanceof Function)
            throw error(expr, "Function '" + expr.getText() + "' must be called!");

        throw error(expr, "Unsupported symbol '" + expr.getText() + "'!");
    }

    private Value emitMemberAccess(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final AstNode symbol = expr.op2().getExprSymbolObject();
        if (symbol instanceof EnumItem)
            return emitEnumItem((EnumItem)symbol, expr.getExprZserioType(), expr);
        if (symbol instanceof BitmaskValue)
            return emitBitmaskValue((BitmaskValue)symbol, expr.getExprZserioType(), expr);
        if (symbol instanceof Constant)
            return emitConstant((Constant)symbol, expr);
        if (symbol instanceof Function)
            throw error(expr, "Function '" + expr.op2().getText() + "' must be called!");
        if (!(symbol instanceof Field) && !(symbol instanceof Parameter))
            throw error(expr, "Unsupported member '" + expr.op2().getText() + "'!");

        final Value object = compoundOperand(expr.op1(), frame);
        if (symbol instanceof Field)
            return emitField(
                    object.frame.object, (Field)symbol, expr.op1().getExprZserioType(), object.frame, expr);

        return emitParameter((Parameter)symbol, object.frame, expr);
    }

    private Value emitField(String object, Field field, ZserioType owner, Frame frame, Expression expr)
            throws ZserioExtensionException
    {
        // optional, defaulted and extended fields and members of choices and unions can be undefined
        final ZserioType ownerType = resolveBaseType(owner);
        final boolean mayBeUndefined = field.isOptional() || field.isExtended() ||
                field.getInitializerExpr() != null || ownerType instanceof ChoiceType ||
                ownerType instanceof UnionType;
        final String code = object + "." + field.getName() + (mayBeUndefined ? "!" : "");

        return typedValue(code, field.getTypeInstantiation(), frame, expr);
    }

    private Value emitParameter(Parameter parameter, Frame frame, Expression expr)
            throws ZserioExtensionException
    {
        final ParameterSource source = frame.parameters;
        switch (source.kind)
        {
        case LOCAL:
            return typedValue(
                    PARAMETER_PREFIX + parameter.getName(), parameter.getTypeReference().getType(), expr);

        case INSTANTIATION:
            {
                final Expression argument = findArgument(source.instantiation, parameter);
                if (argument == null)
                    break;

                final Value value = emit(argument, source.argumentFrame);
                return convertToType(value, parameter.getTypeReference().getType(), null, expr);
            }

        case CONDITIONAL:
            return emitConditional(source.condition, emitParameter(parameter, source.whenTrue, expr),
                    emitParameter(parameter, source.whenFalse, expr), expr);

        default:
            break;
        }

        final String code =
                RUNTIME_PREFIX + "getParameter(" + frame.object + ", " + quote(parameter.getName()) + ")";

        return typedValue(code, parameter.getTypeReference().getType(), expr);
    }

    private Value emitConstant(Constant constant, Expression expr) throws ZserioExtensionException
    {
        // constants are inlined to avoid references to module bindings which may be not initialized yet
        final TypeInstantiation instantiation = constant.getTypeInstantiation();
        final Value value = emit(constant.getValueExpression(), TOP_FRAME);

        return convertToType(value, instantiation.getType(), instantiation, expr);
    }

    private Value emitEnumItem(EnumItem item, ZserioType type, Expression expr) throws ZserioExtensionException
    {
        final ZserioType enumType = resolveBaseType(type);
        if (!(enumType instanceof EnumType))
            throw error(expr, "Unknown enumeration of item '" + item.getName() + "'!");

        return emitNamedValue((EnumType)enumType, item.getName(), item.getValue());
    }

    private Value emitBitmaskValue(BitmaskValue bitmaskValue, ZserioType type, Expression expr)
            throws ZserioExtensionException
    {
        final ZserioType bitmaskType = resolveBaseType(type);
        if (!(bitmaskType instanceof BitmaskType))
            throw error(expr, "Unknown bitmask of value '" + bitmaskValue.getName() + "'!");

        return emitNamedValue((BitmaskType)bitmaskType, bitmaskValue.getName(), bitmaskValue.getValue());
    }

    private Value emitNamedValue(ZserioType type, String itemName, BigInteger value)
    {
        final boolean bigInt = isBigInt(type);
        if (value != null)
            return Value.integerConstant(value, bigInt || !isSafeInteger(value), 10);

        final BigInteger[] bounds = getIntegerBounds(type);

        return Value.integer(
                name.apply(type) + "." + itemName, PRECEDENCE_PRIMARY, bigInt, bounds[0], bounds[1]);
    }

    private Value emitArrayElement(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final Value array = emit(expr.op1(), frame);
        if (array.kind != Kind.ARRAY)
            throw error(expr, "Array expected!");

        final Value index = toNumber(integerOperand(expr.op2(), frame));
        final String code = wrap(array, PRECEDENCE_PRIMARY) + "[" + index.code + "]!";
        final Frame argumentFrame = new Frame(array.frame.object, array.frame.parameters, index);

        return typedValue(code, array.arrayInstantiation.getElementTypeInstantiation(), argumentFrame, expr);
    }

    private Value emitFunctionCall(Expression expr, Frame frame) throws ZserioExtensionException
    {
        Expression callee = expr.op1();
        while (callee.getType() == ZserioParser.LPAREN)
            callee = callee.op1();

        final boolean isMember = callee.getType() == ZserioParser.DOT;
        final AstNode symbol = isMember ? callee.op2().getExprSymbolObject() : callee.getExprSymbolObject();
        if (!(symbol instanceof Function))
            throw error(expr, "Function expected!");

        // the function is inlined in the context of its owner
        final Frame calleeFrame = isMember ? compoundOperand(callee.op1(), frame).frame : frame;
        final Function function = (Function)symbol;
        final Value result = emit(function.getResultExpression(), calleeFrame);

        return convertToType(result, function.getReturnTypeReference().getType(), null, expr);
    }

    private Value emitLengthOf(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final Value operand = emit(expr.op1(), frame);
        switch (operand.kind)
        {
        case ARRAY:
        case BYTES:
            return Value.integer(wrap(operand, PRECEDENCE_PRIMARY) + ".length", PRECEDENCE_PRIMARY, false,
                    BigInteger.ZERO, UINT32_MAX);

        case STRING:
            if (operand.stringConstant != null)
            {
                final byte[] bytes = operand.stringConstant.getBytes(StandardCharsets.UTF_8);
                return Value.integerConstant(BigInteger.valueOf(bytes.length), false, 10);
            }
            return Value.integer(RUNTIME_PREFIX + "lengthOfString(" + operand.code + ")", PRECEDENCE_PRIMARY,
                    false, BigInteger.ZERO, UINT32_MAX);

        default:
            throw error(expr, "Unsupported operand of lengthof!");
        }
    }

    private Value emitNumBits(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final Value operand = integerOperand(expr.op1(), frame);
        if (operand.constant != null)
            return Value.integerConstant(getNumBits(operand.constant), false, 10);

        final BigInteger lower =
                (operand.lowerBound != null) ? getNumBits(operand.lowerBound) : BigInteger.ZERO;
        final BigInteger upper = (operand.upperBound != null) ? getNumBits(operand.upperBound) : UINT8_MAX;

        return Value.integer(
                RUNTIME_PREFIX + "numBits(" + operand.code + ")", PRECEDENCE_PRIMARY, false, lower, upper);
    }

    private Value emitIsSet(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final Value bitmask = integerOperand(expr.op1(), frame);
        final Value mask = integerOperand(expr.op2(), frame);

        return emitComparison(ZserioParser.EQ, emitIntegerBinary(ZserioParser.AND, bitmask, mask), mask, expr);
    }

    private Value emitUnaryPlusMinus(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final Value operand = emit(expr.op1(), frame);
        if (operand.kind != Kind.INTEGER && operand.kind != Kind.FLOAT)
            throw error(expr, "Integer or float expression expected!");

        if (expr.getType() == ZserioParser.PLUS)
            return operand;

        if (operand.constant != null)
        {
            final BigInteger negated = operand.constant.negate();
            return Value.integerConstant(negated, operand.bigInt || !isSafeInteger(negated), operand.radix);
        }

        String operandCode = wrap(operand, PRECEDENCE_UNARY);
        if (operandCode.startsWith("-"))
            operandCode = "(" + operandCode + ")";
        final String code = "-" + operandCode;
        if (operand.kind == Kind.FLOAT)
            return Value.simple(Kind.FLOAT, code, PRECEDENCE_UNARY);

        return Value.integer(
                code, PRECEDENCE_UNARY, operand.bigInt, negate(operand.upperBound), negate(operand.lowerBound));
    }

    private Value emitLogicalNot(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final Value operand = booleanOperand(expr.op1(), frame);
        if (operand.booleanConstant != null)
            return booleanConstant(!operand.booleanConstant.booleanValue());

        return Value.bool("!" + wrap(operand, PRECEDENCE_UNARY), PRECEDENCE_UNARY, null);
    }

    private Value emitBitwiseNot(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final Value operand = integerOperand(expr.op1(), frame);
        final ZserioType type = resolveBaseType(expr.getExprZserioType());
        if (type instanceof BitmaskType)
        {
            // the same as in other generators, a bitmask is complemented within its underlying type
            final BigInteger mask = getIntegerBounds(type)[1];
            if (mask == null)
                throw error(expr, "Unknown bounds of bitmask '" + type.getName() + "'!");
            if (operand.constant != null)
                return Value.integerConstant(operand.constant.not().and(mask), operand.bigInt, 10);
            if (!operand.bigInt && mask.compareTo(INT32_MAX) <= 0)
            {
                return Value.integer("~" + wrap(operand, PRECEDENCE_UNARY) + " & " + mask,
                        PRECEDENCE_BITWISE_AND, false, BigInteger.ZERO, mask);
            }
            if (!operand.bigInt && mask.equals(UINT32_MAX))
            {
                return Value.integer("~" + wrap(operand, PRECEDENCE_UNARY) + " >>> 0", PRECEDENCE_SHIFT, false,
                        BigInteger.ZERO, mask);
            }

            return Value.integer(
                    "~" + wrap(toBigInt(operand), PRECEDENCE_UNARY) + " & " + formatInteger(mask, true, 10),
                    PRECEDENCE_BITWISE_AND, true, BigInteger.ZERO, mask);
        }

        if (operand.constant != null)
        {
            final BigInteger inverted = operand.constant.not();
            return Value.integerConstant(inverted, operand.bigInt || !isSafeInteger(inverted), 10);
        }

        final BigInteger lower = (operand.upperBound != null) ? operand.upperBound.not() : null;
        final BigInteger upper = (operand.lowerBound != null) ? operand.lowerBound.not() : null;
        if (!operand.bigInt && isWithin(operand, INT32_MIN, INT32_MAX))
            return Value.integer("~" + wrap(operand, PRECEDENCE_UNARY), PRECEDENCE_UNARY, false, lower, upper);
        if (!operand.bigInt && isSafe(operand))
        {
            return Value.integer(
                    "-1 - " + wrap(operand, PRECEDENCE_ADDITIVE + 1), PRECEDENCE_ADDITIVE, false, lower, upper);
        }

        return Value.integer(
                "~" + wrap(toBigInt(operand), PRECEDENCE_UNARY), PRECEDENCE_UNARY, true, lower, upper);
    }

    private Value emitArithmetic(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final int operator = expr.getType();
        final Value left = emit(expr.op1(), frame);
        final Value right = emit(expr.op2(), frame);
        if (operator == ZserioParser.PLUS && left.kind == Kind.STRING && right.kind == Kind.STRING)
        {
            if (left.stringConstant != null && right.stringConstant != null)
                return stringConstant(left.stringConstant + right.stringConstant);

            return Value.string(
                    formatBinary(left, " + ", right, PRECEDENCE_ADDITIVE), PRECEDENCE_ADDITIVE, null);
        }

        if (!isNumeric(left) || !isNumeric(right))
            throw error(expr, "Integer or float expressions expected!");

        if (left.kind == Kind.FLOAT || right.kind == Kind.FLOAT)
        {
            final int precedence = getBinaryPrecedence(operator);
            return Value.simple(Kind.FLOAT,
                    formatBinary(toNumber(left), getBinaryOperator(operator), toNumber(right), precedence),
                    precedence);
        }

        return emitIntegerBinary(operator, left, right);
    }

    private Value emitIntegerBinary(int operator, Value left, Value right)
    {
        if (left.constant != null && right.constant != null)
        {
            final BigInteger folded = fold(operator, left.constant, right.constant);
            if (folded != null)
            {
                return Value.integerConstant(folded, left.bigInt || right.bigInt || !isSafeInteger(folded), 10);
            }
        }

        final BigInteger[] bounds = getBounds(operator, left, right);
        if (isBigIntValue(left) || isBigIntValue(right) || !fitsNumber(operator, left, right, bounds))
            return formatBigIntBinary(operator, toBigInt(left), toBigInt(right), bounds);

        return formatNumberBinary(operator, toNumber(left), toNumber(right), bounds);
    }

    private Value emitComparison(int operator, Value left, Value right, Expression expr)
            throws ZserioExtensionException
    {
        final boolean isEquality = operator == ZserioParser.EQ || operator == ZserioParser.NE;
        final int precedence = isEquality ? PRECEDENCE_EQUALITY : PRECEDENCE_RELATIONAL;
        final String operatorCode = getComparisonOperator(operator);
        if (left.kind == Kind.INTEGER && right.kind == Kind.INTEGER)
        {
            if (left.constant != null && right.constant != null)
                return booleanConstant(compare(operator, left.constant.compareTo(right.constant)));

            final boolean bigInt =
                    isBigIntValue(left) || isBigIntValue(right) || !isSafe(left) || !isSafe(right);
            final Value first = bigInt ? toBigInt(left) : toNumber(left);
            final Value second = bigInt ? toBigInt(right) : toNumber(right);

            return Value.bool(formatBinary(first, operatorCode, second, precedence), precedence, null);
        }

        if (left.kind == Kind.BOOLEAN && right.kind == Kind.BOOLEAN && isEquality)
        {
            if (left.booleanConstant != null && right.booleanConstant != null)
            {
                final boolean isEqual =
                        left.booleanConstant.booleanValue() == right.booleanConstant.booleanValue();
                return booleanConstant(isEqual == (operator == ZserioParser.EQ));
            }

            return Value.bool(formatBinary(left, operatorCode, right, precedence), precedence, null);
        }

        if (isNumeric(left) && isNumeric(right))
        {
            return Value.bool(
                    formatBinary(toNumber(left), operatorCode, toNumber(right), precedence), precedence, null);
        }

        throw error(expr, "Comparison of " + left.kind + " values is not supported!");
    }

    private Value emitLogical(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final boolean isAnd = expr.getType() == ZserioParser.LOGICAL_AND;
        final Value left = booleanOperand(expr.op1(), frame);
        if (left.booleanConstant != null)
        {
            // true && x and false || x give x, false && x and true || x do not evaluate x
            return (left.booleanConstant.booleanValue() == isAnd) ? booleanOperand(expr.op2(), frame) : left;
        }

        final Value right = booleanOperand(expr.op2(), frame);
        final int precedence = isAnd ? PRECEDENCE_LOGICAL_AND : PRECEDENCE_LOGICAL_OR;

        return Value.bool(formatBinary(left, isAnd ? " && " : " || ", right, precedence), precedence, null);
    }

    private Value emitConditional(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final Value condition = booleanOperand(expr.op1(), frame);
        if (condition.booleanConstant != null)
            return emit(condition.booleanConstant.booleanValue() ? expr.op2() : expr.op3(), frame);

        return emitConditional(condition, emit(expr.op2(), frame), emit(expr.op3(), frame), expr);
    }

    private Value emitConditional(Value condition, Value whenTrue, Value whenFalse, Expression expr)
            throws ZserioExtensionException
    {
        if (whenTrue.kind != whenFalse.kind && (!isNumeric(whenTrue) || !isNumeric(whenFalse)))
            throw error(expr, "Incompatible branches of conditional expression!");

        final String conditionCode = wrap(condition, PRECEDENCE_CONDITIONAL + 1);
        if (whenTrue.kind != whenFalse.kind || whenTrue.kind == Kind.FLOAT)
        {
            return Value.simple(Kind.FLOAT,
                    formatConditional(conditionCode, toNumber(whenTrue), toNumber(whenFalse)),
                    PRECEDENCE_CONDITIONAL);
        }

        final String code = formatConditional(conditionCode, whenTrue, whenFalse);
        switch (whenTrue.kind)
        {
        case INTEGER:
            {
                final boolean bigInt = isBigIntValue(whenTrue) || isBigIntValue(whenFalse) ||
                        !isSafe(whenTrue) || !isSafe(whenFalse);
                final Value first = bigInt ? toBigInt(whenTrue) : toNumber(whenTrue);
                final Value second = bigInt ? toBigInt(whenFalse) : toNumber(whenFalse);
                final BigInteger lower = (first.lowerBound != null && second.lowerBound != null)
                        ? first.lowerBound.min(second.lowerBound)
                        : null;
                final BigInteger upper = (first.upperBound != null && second.upperBound != null)
                        ? first.upperBound.max(second.upperBound)
                        : null;

                return Value.integer(formatConditional(conditionCode, first, second), PRECEDENCE_CONDITIONAL,
                        bigInt, lower, upper);
            }

        case BOOLEAN:
            return Value.bool(code, PRECEDENCE_CONDITIONAL, null);

        case STRING:
            return Value.string(code, PRECEDENCE_CONDITIONAL, null);

        case COMPOUND:
            {
                final ParameterSource parameters =
                        ParameterSource.conditional(condition, whenTrue.frame, whenFalse.frame);
                return Value.compound(
                        code, PRECEDENCE_CONDITIONAL, new Frame("(" + code + ")", parameters, null));
            }

        case ARRAY:
            if (whenTrue.arrayInstantiation.getElementTypeInstantiation() instanceof
                    ParameterizedTypeInstantiation)
            {
                throw error(expr, "Conditional arrays of parameterized types are not supported!");
            }
            return Value.array(code, PRECEDENCE_CONDITIONAL, whenTrue.frame, whenTrue.arrayInstantiation);

        default:
            return Value.simple(whenTrue.kind, code, PRECEDENCE_CONDITIONAL);
        }
    }

    private Value integerOperand(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final Value value = emit(expr, frame);
        if (value.kind != Kind.INTEGER)
            throw error(expr, "Integer expression expected!");

        return value;
    }

    private Value booleanOperand(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final Value value = emit(expr, frame);
        if (value.kind != Kind.BOOLEAN)
            throw error(expr, "Boolean expression expected!");

        return value;
    }

    private Value compoundOperand(Expression expr, Frame frame) throws ZserioExtensionException
    {
        final Value value = emit(expr, frame);
        if (value.kind != Kind.COMPOUND)
            throw error(expr, "Compound expression expected!");

        return value;
    }

    private static Value typedValue(String code, TypeInstantiation instantiation, Frame argumentFrame,
            Expression expr) throws ZserioExtensionException
    {
        if (instantiation instanceof ArrayInstantiation)
        {
            return Value.array(code, PRECEDENCE_PRIMARY, argumentFrame, (ArrayInstantiation)instantiation);
        }

        final ZserioType baseType = resolveBaseType(instantiation.getBaseType());
        if (isIntegerType(baseType))
        {
            final BigInteger[] bounds = getIntegerBounds(instantiation);
            return Value.integer(code, PRECEDENCE_PRIMARY, isBigInt(instantiation), bounds[0], bounds[1]);
        }

        if (baseType instanceof CompoundType)
        {
            final ParameterSource parameters = (instantiation instanceof ParameterizedTypeInstantiation)
                    ? ParameterSource.instantiation(
                              (ParameterizedTypeInstantiation)instantiation, argumentFrame)
                    : ParameterSource.STORED;
            return Value.compound(code, PRECEDENCE_PRIMARY, new Frame(code, parameters, null));
        }

        return simpleValue(code, baseType, expr);
    }

    private static Value typedValue(String code, ZserioType type, Expression expr)
            throws ZserioExtensionException
    {
        final ZserioType baseType = resolveBaseType(type);
        if (isIntegerType(baseType))
        {
            final BigInteger[] bounds = getIntegerBounds(baseType);
            return Value.integer(code, PRECEDENCE_PRIMARY, isBigInt(baseType), bounds[0], bounds[1]);
        }

        if (baseType instanceof CompoundType)
            return Value.compound(code, PRECEDENCE_PRIMARY, new Frame(code, ParameterSource.STORED, null));

        return simpleValue(code, baseType, expr);
    }

    private static Value simpleValue(String code, ZserioType baseType, Expression expr)
            throws ZserioExtensionException
    {
        if (baseType instanceof FloatType)
            return Value.simple(Kind.FLOAT, code, PRECEDENCE_PRIMARY);
        if (baseType instanceof BooleanType)
            return Value.bool(code, PRECEDENCE_PRIMARY, null);
        if (baseType instanceof StringType)
            return Value.string(code, PRECEDENCE_PRIMARY, null);
        if (baseType instanceof BytesType)
            return Value.simple(Kind.BYTES, code, PRECEDENCE_PRIMARY);
        if (baseType instanceof ExternType)
            return Value.simple(Kind.EXTERN, code, PRECEDENCE_PRIMARY);

        throw error(expr, "Unsupported type '" + ((baseType != null) ? baseType.getName() : "?") + "'!");
    }

    private static Value convertToType(Value value, ZserioType type, TypeInstantiation instantiation,
            Expression expr) throws ZserioExtensionException
    {
        final ZserioType baseType = resolveBaseType(type);
        if (isIntegerType(baseType))
        {
            if (value.kind != Kind.INTEGER)
                throw error(expr, "Integer expression expected!");

            final boolean bigInt = (instantiation != null) ? isBigInt(instantiation) : isBigInt(baseType);
            if (value.constant != null)
                return Value.integerConstant(
                        value.constant, bigInt || !isSafeInteger(value.constant), value.radix);

            // the value is expected to be valid for the type which can narrow its bounds
            final BigInteger[] bounds =
                    (instantiation != null) ? getIntegerBounds(instantiation) : getIntegerBounds(baseType);
            BigInteger lower = (value.lowerBound == null || bounds[0] == null)
                    ? bounds[0]
                    : value.lowerBound.max(bounds[0]);
            BigInteger upper = (value.upperBound == null || bounds[1] == null)
                    ? bounds[1]
                    : value.upperBound.min(bounds[1]);
            if (lower != null && upper != null && lower.compareTo(upper) > 0)
            {
                lower = bounds[0];
                upper = bounds[1];
            }
            final Value converted = bigInt ? toBigInt(value) : toNumber(value);

            return Value.integer(converted.code, converted.precedence, bigInt, lower, upper);
        }

        if (baseType instanceof FloatType && value.kind == Kind.INTEGER)
        {
            final Value converted = toNumber(value);
            return Value.simple(Kind.FLOAT, converted.code, converted.precedence);
        }

        return value;
    }

    private static Expression findArgument(ParameterizedTypeInstantiation instantiation, Parameter parameter)
    {
        final ZserioType baseType = resolveBaseType(instantiation.getBaseType());
        if (!(baseType instanceof CompoundType))
            return null;

        final List<Parameter> parameters = ((CompoundType)baseType).getTypeParameters();
        final List<Expression> arguments = instantiation.getTypeArguments();
        for (int i = 0; i < parameters.size() && i < arguments.size(); i++)
        {
            if (parameters.get(i) == parameter)
                return arguments.get(i);
        }

        for (int i = 0; i < parameters.size() && i < arguments.size(); i++)
        {
            if (parameters.get(i).getName().equals(parameter.getName()))
                return arguments.get(i);
        }

        return null;
    }

    private static Value literal(String text, int radix)
    {
        final BigInteger value = new BigInteger(text, radix);

        return Value.integerConstant(value, !isSafeInteger(value), radix);
    }

    private static Value booleanConstant(boolean value)
    {
        return Value.bool(value ? "true" : "false", PRECEDENCE_PRIMARY, value);
    }

    private static Value stringConstant(String value)
    {
        return Value.string(quote(value), PRECEDENCE_PRIMARY, value);
    }

    private static Value toBigInt(Value value)
    {
        if (value.constant != null)
            return Value.integerConstant(value.constant, true, value.radix);
        if (value.bigInt)
            return value;

        return Value.integer(
                "BigInt(" + value.code + ")", PRECEDENCE_PRIMARY, true, value.lowerBound, value.upperBound);
    }

    private static Value toNumber(Value value)
    {
        if (value.kind != Kind.INTEGER)
            return value;
        if (value.constant != null)
            return Value.integerConstant(value.constant, false, value.radix);
        if (!value.bigInt)
            return value;

        return Value.integer(
                "Number(" + value.code + ")", PRECEDENCE_PRIMARY, false, value.lowerBound, value.upperBound);
    }

    private static boolean fitsNumber(int operator, Value left, Value right, BigInteger[] bounds)
    {
        if (!isSafe(left) || !isSafe(right))
            return false;

        switch (operator)
        {
        case ZserioParser.PLUS:
        case ZserioParser.MINUS:
        case ZserioParser.MULTIPLY:
            return isSafe(bounds);

        case ZserioParser.DIVIDE:
        case ZserioParser.MODULO:
            return true;

        case ZserioParser.LSHIFT:
            return right.lowerBound.signum() >= 0 && isSafe(bounds);

        case ZserioParser.RSHIFT:
            return right.lowerBound.signum() >= 0 && right.upperBound.compareTo(MAX_POWER_OF_TWO_EXPONENT) <= 0;

        default:
            return isWithin(bounds, INT32_MIN, INT32_MAX) || isWithin(bounds, BigInteger.ZERO, UINT32_MAX);
        }
    }

    private static Value formatNumberBinary(int operator, Value left, Value right, BigInteger[] bounds)
    {
        switch (operator)
        {
        case ZserioParser.DIVIDE:
            if (isNonZeroConstant(right))
            {
                return numberResult(
                        "Math.trunc(" + formatBinary(left, " / ", right, PRECEDENCE_MULTIPLICATIVE) + ")",
                        PRECEDENCE_PRIMARY, bounds);
            }
            return numberResult(
                    RUNTIME_PREFIX + "div(" + left.code + ", " + right.code + ")", PRECEDENCE_PRIMARY, bounds);

        case ZserioParser.MODULO:
            if (isNonZeroConstant(right))
            {
                return numberResult(formatBinary(left, " % ", right, PRECEDENCE_MULTIPLICATIVE),
                        PRECEDENCE_MULTIPLICATIVE, bounds);
            }
            return numberResult(
                    RUNTIME_PREFIX + "mod(" + left.code + ", " + right.code + ")", PRECEDENCE_PRIMARY, bounds);

        case ZserioParser.LSHIFT:
            if (right.upperBound.compareTo(MAX_NUMBER_SHIFT) <= 0)
            {
                // operators of numbers work with 32 bits
                final String shifted = formatBinary(left, " << ", right, PRECEDENCE_SHIFT);
                if (isWithin(bounds, INT32_MIN, INT32_MAX))
                    return numberResult(shifted, PRECEDENCE_SHIFT, bounds);
                if (isWithin(bounds, BigInteger.ZERO, UINT32_MAX))
                    return numberResult("(" + shifted + ") >>> 0", PRECEDENCE_SHIFT, bounds);
            }
            return numberResult(wrap(left, PRECEDENCE_MULTIPLICATIVE) + " * " + formatPowerOfTwo(right),
                    PRECEDENCE_MULTIPLICATIVE, bounds);

        case ZserioParser.RSHIFT:
            if (right.upperBound.compareTo(MAX_NUMBER_SHIFT) <= 0)
            {
                if (isWithin(left, INT32_MIN, INT32_MAX))
                {
                    return numberResult(
                            formatBinary(left, " >> ", right, PRECEDENCE_SHIFT), PRECEDENCE_SHIFT, bounds);
                }
                if (isWithin(left, BigInteger.ZERO, UINT32_MAX))
                {
                    return numberResult(
                            formatBinary(left, " >>> ", right, PRECEDENCE_SHIFT), PRECEDENCE_SHIFT, bounds);
                }
            }
            return numberResult("Math.floor(" + wrap(left, PRECEDENCE_MULTIPLICATIVE) + " / " +
                            formatPowerOfTwo(right) + ")",
                    PRECEDENCE_PRIMARY, bounds);

        case ZserioParser.AND:
        case ZserioParser.OR:
        case ZserioParser.XOR:
            {
                final int precedence = getBinaryPrecedence(operator);
                final String code = formatBinary(left, getBinaryOperator(operator), right, precedence);
                if (isWithin(bounds, INT32_MIN, INT32_MAX))
                    return numberResult(code, precedence, bounds);

                return numberResult("(" + code + ") >>> 0", PRECEDENCE_SHIFT, bounds);
            }

        default:
            {
                final int precedence = getBinaryPrecedence(operator);
                return numberResult(
                        formatBinary(left, getBinaryOperator(operator), right, precedence), precedence, bounds);
            }
        }
    }

    private static Value numberResult(String code, int precedence, BigInteger[] bounds)
    {
        return Value.integer(code, precedence, false, bounds[0], bounds[1]);
    }

    private static Value formatBigIntBinary(int operator, Value left, Value right, BigInteger[] bounds)
    {
        final int precedence = getBinaryPrecedence(operator);

        return Value.integer(formatBinary(left, getBinaryOperator(operator), right, precedence), precedence,
                true, bounds[0], bounds[1]);
    }

    private static String formatPowerOfTwo(Value exponent)
    {
        if (exponent.constant != null && exponent.constant.compareTo(MAX_POWER_OF_TWO_LITERAL) <= 0)
            return BigInteger.ONE.shiftLeft(exponent.constant.intValue()).toString();

        return "2 ** " + wrap(exponent, PRECEDENCE_EXPONENTIATION);
    }

    private static BigInteger fold(int operator, BigInteger left, BigInteger right)
    {
        switch (operator)
        {
        case ZserioParser.PLUS:
            return left.add(right);

        case ZserioParser.MINUS:
            return left.subtract(right);

        case ZserioParser.MULTIPLY:
            return left.multiply(right);

        case ZserioParser.DIVIDE:
            return (right.signum() == 0) ? null : left.divide(right);

        case ZserioParser.MODULO:
            return (right.signum() == 0) ? null : left.remainder(right);

        case ZserioParser.LSHIFT:
            if (right.signum() < 0 || right.compareTo(MAX_SHIFT) > 0)
                return null;
            return left.shiftLeft(right.intValue());

        case ZserioParser.RSHIFT:
            if (right.signum() < 0)
                return null;
            return left.shiftRight(right.min(MAX_SHIFT).intValue());

        case ZserioParser.AND:
            return left.and(right);

        case ZserioParser.OR:
            return left.or(right);

        case ZserioParser.XOR:
            return left.xor(right);

        default:
            return null;
        }
    }

    private static BigInteger[] getBounds(int operator, Value left, Value right)
    {
        final BigInteger leftLower = left.lowerBound;
        final BigInteger leftUpper = left.upperBound;
        final BigInteger rightLower = right.lowerBound;
        final BigInteger rightUpper = right.upperBound;
        final boolean isKnown =
                leftLower != null && leftUpper != null && rightLower != null && rightUpper != null;
        switch (operator)
        {
        case ZserioParser.PLUS:
            return new BigInteger[] {add(leftLower, rightLower), add(leftUpper, rightUpper)};

        case ZserioParser.MINUS:
            return new BigInteger[] {add(leftLower, negate(rightUpper)), add(leftUpper, negate(rightLower))};

        case ZserioParser.MULTIPLY:
            if (!isKnown)
                return new BigInteger[2];
            return getMinMax(leftLower.multiply(rightLower), leftLower.multiply(rightUpper),
                    leftUpper.multiply(rightLower), leftUpper.multiply(rightUpper));

        case ZserioParser.DIVIDE:
            if (leftLower == null || leftUpper == null)
                return new BigInteger[2];
            if (rightLower != null && rightUpper != null &&
                    (rightLower.signum() > 0 || rightUpper.signum() < 0))
            {
                return getMinMax(leftLower.divide(rightLower), leftLower.divide(rightUpper),
                        leftUpper.divide(rightLower), leftUpper.divide(rightUpper));
            }
            else
            {
                final BigInteger magnitude = leftLower.abs().max(leftUpper.abs());
                return new BigInteger[] {magnitude.negate(), magnitude};
            }

        case ZserioParser.MODULO:
            return getModuloBounds(leftLower, leftUpper, rightLower, rightUpper);

        case ZserioParser.LSHIFT:
            if (!isKnown || rightLower.signum() < 0 || rightUpper.compareTo(MAX_SHIFT) > 0)
                return new BigInteger[2];
            return getMinMax(leftLower.shiftLeft(rightLower.intValue()),
                    leftLower.shiftLeft(rightUpper.intValue()), leftUpper.shiftLeft(rightLower.intValue()),
                    leftUpper.shiftLeft(rightUpper.intValue()));

        case ZserioParser.RSHIFT:
            {
                if (leftLower == null || leftUpper == null || rightLower == null || rightLower.signum() < 0)
                    return new BigInteger[2];
                final int minShift = rightLower.min(MAX_SHIFT).intValue();
                final int maxShift =
                        (rightUpper == null) ? MAX_SHIFT.intValue() : rightUpper.min(MAX_SHIFT).intValue();
                return getMinMax(leftLower.shiftRight(minShift), leftLower.shiftRight(maxShift),
                        leftUpper.shiftRight(minShift), leftUpper.shiftRight(maxShift));
            }

        default:
            if (!isKnown)
                return new BigInteger[2];
            return getBitwiseBounds(operator, leftLower, leftUpper, rightLower, rightUpper);
        }
    }

    private static BigInteger[] getModuloBounds(
            BigInteger leftLower, BigInteger leftUpper, BigInteger rightLower, BigInteger rightUpper)
    {
        // the remainder has the sign of the dividend and it is smaller than the divisor in magnitude
        BigInteger limit = null;
        if (rightLower != null && rightUpper != null)
            limit = rightLower.abs().max(rightUpper.abs()).subtract(BigInteger.ONE).max(BigInteger.ZERO);

        BigInteger lower = BigInteger.ZERO;
        if (leftLower == null || leftLower.signum() < 0)
        {
            if (limit == null)
                lower = leftLower;
            else
                lower = (leftLower == null) ? limit.negate() : leftLower.max(limit.negate());
        }

        BigInteger upper = BigInteger.ZERO;
        if (leftUpper == null || leftUpper.signum() > 0)
        {
            if (limit == null)
                upper = leftUpper;
            else
                upper = (leftUpper == null) ? limit : leftUpper.min(limit);
        }

        return new BigInteger[] {lower, upper};
    }

    private static BigInteger[] getBitwiseBounds(int operator, BigInteger leftLower, BigInteger leftUpper,
            BigInteger rightLower, BigInteger rightUpper)
    {
        final boolean isLeftNonNegative = leftLower.signum() >= 0;
        final boolean isRightNonNegative = rightLower.signum() >= 0;
        if (operator == ZserioParser.AND && (isLeftNonNegative || isRightNonNegative))
        {
            final BigInteger upper;
            if (isLeftNonNegative && isRightNonNegative)
                upper = leftUpper.min(rightUpper);
            else
                upper = isLeftNonNegative ? leftUpper : rightUpper;
            return new BigInteger[] {BigInteger.ZERO, upper};
        }

        final int numBits = Math.max(Math.max(leftLower.bitLength(), leftUpper.bitLength()),
                Math.max(rightLower.bitLength(), rightUpper.bitLength()));
        final BigInteger limit = BigInteger.ONE.shiftLeft(numBits);
        final BigInteger lower = (isLeftNonNegative && isRightNonNegative) ? BigInteger.ZERO : limit.negate();

        return new BigInteger[] {lower, limit.subtract(BigInteger.ONE)};
    }

    private static BigInteger[] getMinMax(BigInteger... values)
    {
        BigInteger min = values[0];
        BigInteger max = values[0];
        for (BigInteger value : values)
        {
            min = min.min(value);
            max = max.max(value);
        }

        return new BigInteger[] {min, max};
    }

    private static BigInteger add(BigInteger first, BigInteger second)
    {
        return (first == null || second == null) ? null : first.add(second);
    }

    private static BigInteger negate(BigInteger value)
    {
        return (value == null) ? null : value.negate();
    }

    private static BigInteger getNumBits(BigInteger numValues)
    {
        // the same as numbits in runtimes, zero for values which are not positive
        if (numValues.signum() <= 0)
            return BigInteger.ZERO;
        if (numValues.equals(BigInteger.ONE))
            return BigInteger.ONE;

        return BigInteger.valueOf(numValues.subtract(BigInteger.ONE).bitLength());
    }

    private static boolean compare(int operator, int comparison)
    {
        switch (operator)
        {
        case ZserioParser.EQ:
            return comparison == 0;

        case ZserioParser.NE:
            return comparison != 0;

        case ZserioParser.LT:
            return comparison < 0;

        case ZserioParser.LE:
            return comparison <= 0;

        case ZserioParser.GT:
            return comparison > 0;

        default:
            return comparison >= 0;
        }
    }

    private static String getComparisonOperator(int operator)
    {
        switch (operator)
        {
        case ZserioParser.EQ:
            return " === ";

        case ZserioParser.NE:
            return " !== ";

        case ZserioParser.LT:
            return " < ";

        case ZserioParser.LE:
            return " <= ";

        case ZserioParser.GT:
            return " > ";

        default:
            return " >= ";
        }
    }

    private static String getBinaryOperator(int operator)
    {
        switch (operator)
        {
        case ZserioParser.PLUS:
            return " + ";

        case ZserioParser.MINUS:
            return " - ";

        case ZserioParser.MULTIPLY:
            return " * ";

        case ZserioParser.DIVIDE:
            return " / ";

        case ZserioParser.MODULO:
            return " % ";

        case ZserioParser.LSHIFT:
            return " << ";

        case ZserioParser.RSHIFT:
            return " >> ";

        case ZserioParser.AND:
            return " & ";

        case ZserioParser.OR:
            return " | ";

        default:
            return " ^ ";
        }
    }

    private static int getBinaryPrecedence(int operator)
    {
        switch (operator)
        {
        case ZserioParser.PLUS:
        case ZserioParser.MINUS:
            return PRECEDENCE_ADDITIVE;

        case ZserioParser.MULTIPLY:
        case ZserioParser.DIVIDE:
        case ZserioParser.MODULO:
            return PRECEDENCE_MULTIPLICATIVE;

        case ZserioParser.LSHIFT:
        case ZserioParser.RSHIFT:
            return PRECEDENCE_SHIFT;

        case ZserioParser.AND:
            return PRECEDENCE_BITWISE_AND;

        case ZserioParser.OR:
            return PRECEDENCE_BITWISE_OR;

        default:
            return PRECEDENCE_BITWISE_XOR;
        }
    }

    private static String formatBinary(Value left, String operator, Value right, int precedence)
    {
        return wrap(left, precedence) + operator + wrap(right, precedence + 1);
    }

    private static String formatConditional(String condition, Value whenTrue, Value whenFalse)
    {
        return condition + " ? " + wrap(whenTrue, PRECEDENCE_CONDITIONAL + 1) + " : " +
                wrap(whenFalse, PRECEDENCE_CONDITIONAL + 1);
    }

    private static String wrap(Value value, int precedence)
    {
        return (value.precedence >= precedence) ? value.code : "(" + value.code + ")";
    }

    private static String formatInteger(BigInteger value, boolean bigInt, int radix)
    {
        final BigInteger magnitude = value.abs();
        final String digits;
        switch (radix)
        {
        case 16:
            digits = "0x" + magnitude.toString(16).toUpperCase(java.util.Locale.ENGLISH);
            break;

        case 8:
            digits = "0o" + magnitude.toString(8);
            break;

        case 2:
            digits = "0b" + magnitude.toString(2);
            break;

        default:
            digits = magnitude.toString();
            break;
        }

        return ((value.signum() < 0) ? "-" : "") + digits + (bigInt ? "n" : "");
    }

    private static String formatFloatLiteral(String text)
    {
        // leading zeros are not allowed in strict mode
        int start = 0;
        while (start + 1 < text.length() && text.charAt(start) == '0' &&
                Character.isDigit(text.charAt(start + 1)))
        {
            start++;
        }

        return text.substring(start);
    }

    private static String unescapeString(Expression expr) throws ZserioExtensionException
    {
        final String text = expr.getText();
        final int begin = text.indexOf('"');
        final int end = text.lastIndexOf('"');
        final String literal = (begin >= 0 && end > begin) ? text.substring(begin + 1, end) : text;
        final StringBuilder buffer = new StringBuilder();
        int index = 0;
        while (index < literal.length())
        {
            final char character = literal.charAt(index);
            if (character != '\\' || index + 1 >= literal.length())
            {
                buffer.append(character);
                index++;
                continue;
            }

            final char escape = literal.charAt(index + 1);
            switch (escape)
            {
            case 'n':
                buffer.append('\n');
                index += 2;
                break;

            case 'r':
                buffer.append('\r');
                index += 2;
                break;

            case 't':
                buffer.append('\t');
                index += 2;
                break;

            case 'f':
                buffer.append('\f');
                index += 2;
                break;

            case 'u':
                buffer.append((char)parseEscape(expr, literal, index + 2, 4, 16));
                index += 6;
                break;

            case 'x':
                buffer.append((char)parseEscape(expr, literal, index + 2, 2, 16));
                index += 4;
                break;

            case '0':
                {
                    // zserio octal escape is \0 followed by [0-3]? octal digit octal digit?
                    final int digitsStart = index + 2;
                    int numDigits = 1;
                    if (isOctalDigit(literal, digitsStart + 1))
                    {
                        numDigits =
                                (literal.charAt(digitsStart) <= '3' && isOctalDigit(literal, digitsStart + 2))
                                ? 3
                                : 2;
                    }
                    buffer.append((char)parseEscape(expr, literal, digitsStart, numDigits, 8));
                    index = digitsStart + numDigits;
                    break;
                }

            default:
                buffer.append(escape);
                index += 2;
                break;
            }
        }

        return buffer.toString();
    }

    private static int parseEscape(Expression expr, String literal, int start, int length, int radix)
            throws ZserioExtensionException
    {
        if (start + length > literal.length())
            throw error(expr, "Invalid escape sequence in string literal!");

        try
        {
            return Integer.parseInt(literal.substring(start, start + length), radix);
        }
        catch (NumberFormatException exception)
        {
            throw error(expr, "Invalid escape sequence in string literal!");
        }
    }

    private static boolean isOctalDigit(String text, int index)
    {
        return index < text.length() && text.charAt(index) >= '0' && text.charAt(index) <= '7';
    }

    private static String quote(String value)
    {
        final StringBuilder buffer = new StringBuilder("\"");
        for (int i = 0; i < value.length(); i++)
        {
            final char character = value.charAt(i);
            switch (character)
            {
            case '"':
                buffer.append("\\\"");
                break;

            case '\\':
                buffer.append("\\\\");
                break;

            case '\n':
                buffer.append("\\n");
                break;

            case '\r':
                buffer.append("\\r");
                break;

            case '\t':
                buffer.append("\\t");
                break;

            default:
                if (character < 0x20 || character > 0x7E)
                {
                    final String hex = Integer.toHexString(character);
                    buffer.append("\\u");
                    for (int pad = hex.length(); pad < 4; pad++)
                        buffer.append('0');
                    buffer.append(hex);
                }
                else
                {
                    buffer.append(character);
                }
                break;
            }
        }

        return buffer.append('"').toString();
    }

    private static ZserioType resolveBaseType(ZserioType type)
    {
        ZserioType baseType = type;
        while (true)
        {
            if (baseType instanceof Subtype)
                baseType = ((Subtype)baseType).getBaseTypeReference().getType();
            else if (baseType instanceof InstantiateType)
                baseType = ((InstantiateType)baseType).getTypeReference().getType();
            else
                return baseType;
        }
    }

    private static boolean isIntegerType(ZserioType baseType)
    {
        return baseType instanceof IntegerType || baseType instanceof EnumType ||
                baseType instanceof BitmaskType;
    }

    private static BigInteger[] getIntegerBounds(TypeInstantiation instantiation)
    {
        if (instantiation instanceof DynamicBitFieldInstantiation)
        {
            final DynamicBitFieldInstantiation dynamicBitField = (DynamicBitFieldInstantiation)instantiation;
            return new BigInteger[] {dynamicBitField.getLowerBound(), dynamicBitField.getUpperBound()};
        }

        final ZserioType baseType = resolveBaseType(instantiation.getBaseType());
        if (baseType instanceof IntegerType)
        {
            final IntegerType integerType = (IntegerType)baseType;
            return new BigInteger[] {
                    integerType.getLowerBound(instantiation), integerType.getUpperBound(instantiation)};
        }

        return getIntegerBounds(baseType);
    }

    private static BigInteger[] getIntegerBounds(ZserioType type)
    {
        final ZserioType baseType = resolveBaseType(type);
        if (baseType instanceof EnumType)
            return getIntegerBounds(((EnumType)baseType).getTypeInstantiation());
        if (baseType instanceof BitmaskType)
            return getIntegerBounds(((BitmaskType)baseType).getTypeInstantiation());
        if (baseType instanceof IntegerType)
        {
            final IntegerType integerType = (IntegerType)baseType;
            return new BigInteger[] {integerType.getLowerBound(), integerType.getUpperBound()};
        }

        return new BigInteger[2];
    }

    private static boolean isNumeric(Value value)
    {
        return value.kind == Kind.INTEGER || value.kind == Kind.FLOAT;
    }

    private static boolean isBigIntValue(Value value)
    {
        return value.constant == null && value.bigInt;
    }

    private static boolean isNonZeroConstant(Value value)
    {
        return value.constant != null && value.constant.signum() != 0;
    }

    private static boolean isSafeInteger(BigInteger value)
    {
        return value.compareTo(MIN_SAFE_INTEGER) >= 0 && value.compareTo(MAX_SAFE_INTEGER) <= 0;
    }

    private static boolean isSafe(Value value)
    {
        return value.kind == Kind.INTEGER && isWithin(value, MIN_SAFE_INTEGER, MAX_SAFE_INTEGER);
    }

    private static boolean isSafe(BigInteger[] bounds)
    {
        return isWithin(bounds, MIN_SAFE_INTEGER, MAX_SAFE_INTEGER);
    }

    private static boolean isWithin(Value value, BigInteger lower, BigInteger upper)
    {
        return isWithin(new BigInteger[] {value.lowerBound, value.upperBound}, lower, upper);
    }

    private static boolean isWithin(BigInteger[] bounds, BigInteger lower, BigInteger upper)
    {
        return bounds[0] != null && bounds[1] != null && bounds[0].compareTo(lower) >= 0 &&
                bounds[1].compareTo(upper) <= 0;
    }

    private static ZserioExtensionException error(Expression expr, String message)
    {
        final String location = (expr.getLocation() != null) ? expr.getLocation().toString() : "";

        return new ZserioExtensionException(location.isEmpty() ? message : location + ": " + message);
    }

    private enum Kind
    {
        INTEGER,
        FLOAT,
        BOOLEAN,
        STRING,
        BYTES,
        EXTERN,
        COMPOUND,
        ARRAY
    }

    /**
     * Formatted value. Integers know their representation, constant value and bounds, compounds know how to
     * resolve their parameters and arrays know how to evaluate arguments of their elements.
     */
    private static final class Value
    {
        private Value(Kind kind, String code, int precedence, boolean bigInt, BigInteger constant, int radix,
                BigInteger lowerBound, BigInteger upperBound, Boolean booleanConstant, String stringConstant,
                Frame frame, ArrayInstantiation arrayInstantiation)
        {
            this.kind = kind;
            this.code = code;
            this.precedence = precedence;
            this.bigInt = bigInt;
            this.constant = constant;
            this.radix = radix;
            this.lowerBound = lowerBound;
            this.upperBound = upperBound;
            this.booleanConstant = booleanConstant;
            this.stringConstant = stringConstant;
            this.frame = frame;
            this.arrayInstantiation = arrayInstantiation;
        }

        static Value integer(
                String code, int precedence, boolean bigInt, BigInteger lowerBound, BigInteger upperBound)
        {
            return new Value(Kind.INTEGER, code, precedence, bigInt, null, 10, lowerBound, upperBound, null,
                    null, null, null);
        }

        static Value integerConstant(BigInteger value, boolean bigInt, int radix)
        {
            final int precedence = (value.signum() < 0) ? PRECEDENCE_UNARY : PRECEDENCE_PRIMARY;
            return new Value(Kind.INTEGER, formatInteger(value, bigInt, radix), precedence, bigInt, value,
                    radix, value, value, null, null, null, null);
        }

        static Value bool(String code, int precedence, Boolean constant)
        {
            return new Value(
                    Kind.BOOLEAN, code, precedence, false, null, 10, null, null, constant, null, null, null);
        }

        static Value string(String code, int precedence, String constant)
        {
            return new Value(
                    Kind.STRING, code, precedence, false, null, 10, null, null, null, constant, null, null);
        }

        static Value compound(String code, int precedence, Frame frame)
        {
            return new Value(
                    Kind.COMPOUND, code, precedence, false, null, 10, null, null, null, null, frame, null);
        }

        static Value array(String code, int precedence, Frame frame, ArrayInstantiation arrayInstantiation)
        {
            return new Value(Kind.ARRAY, code, precedence, false, null, 10, null, null, null, null, frame,
                    arrayInstantiation);
        }

        static Value simple(Kind kind, String code, int precedence)
        {
            return new Value(kind, code, precedence, false, null, 10, null, null, null, null, null, null);
        }

        private final Kind kind;
        private final String code;
        private final int precedence;
        private final boolean bigInt;
        private final BigInteger constant;
        private final int radix;
        private final BigInteger lowerBound;
        private final BigInteger upperBound;
        private final Boolean booleanConstant;
        private final String stringConstant;
        private final Frame frame;
        private final ArrayInstantiation arrayInstantiation;
    }

    /**
     * Context of a compound object. The object is accessed by fields, functions are inlined into it and its
     * parameters are resolved from its source. The index is used by arguments of array elements.
     */
    private static final class Frame
    {
        Frame(String object, ParameterSource parameters, Value index)
        {
            this.object = object;
            this.parameters = parameters;
            this.index = index;
        }

        private final String object;
        private final ParameterSource parameters;
        private final Value index;
    }

    private enum SourceKind
    {
        LOCAL,
        STORED,
        INSTANTIATION,
        CONDITIONAL
    }

    /**
     * Source of parameters of a compound object.
     */
    private static final class ParameterSource
    {
        private ParameterSource(SourceKind kind, ParameterizedTypeInstantiation instantiation,
                Frame argumentFrame, Value condition, Frame whenTrue, Frame whenFalse)
        {
            this.kind = kind;
            this.instantiation = instantiation;
            this.argumentFrame = argumentFrame;
            this.condition = condition;
            this.whenTrue = whenTrue;
            this.whenFalse = whenFalse;
        }

        static ParameterSource instantiation(ParameterizedTypeInstantiation instantiation, Frame argumentFrame)
        {
            return new ParameterSource(
                    SourceKind.INSTANTIATION, instantiation, argumentFrame, null, null, null);
        }

        static ParameterSource conditional(Value condition, Frame whenTrue, Frame whenFalse)
        {
            return new ParameterSource(SourceKind.CONDITIONAL, null, null, condition, whenTrue, whenFalse);
        }

        private static final ParameterSource LOCAL =
                new ParameterSource(SourceKind.LOCAL, null, null, null, null, null);
        private static final ParameterSource STORED =
                new ParameterSource(SourceKind.STORED, null, null, null, null, null);

        private final SourceKind kind;
        private final ParameterizedTypeInstantiation instantiation;
        private final Frame argumentFrame;
        private final Value condition;
        private final Frame whenTrue;
        private final Frame whenFalse;
    }

    private static final int PRECEDENCE_CONDITIONAL = 2;
    private static final int PRECEDENCE_LOGICAL_OR = 3;
    private static final int PRECEDENCE_LOGICAL_AND = 4;
    private static final int PRECEDENCE_BITWISE_OR = 5;
    private static final int PRECEDENCE_BITWISE_XOR = 6;
    private static final int PRECEDENCE_BITWISE_AND = 7;
    private static final int PRECEDENCE_EQUALITY = 8;
    private static final int PRECEDENCE_RELATIONAL = 9;
    private static final int PRECEDENCE_SHIFT = 10;
    private static final int PRECEDENCE_ADDITIVE = 11;
    private static final int PRECEDENCE_MULTIPLICATIVE = 12;
    private static final int PRECEDENCE_EXPONENTIATION = 13;
    private static final int PRECEDENCE_UNARY = 14;
    private static final int PRECEDENCE_PRIMARY = 20;

    private static final int MAX_DEPTH = 512;
    private static final int NUMBER_MAX_BIT_SIZE = 32;
    private static final int VARSIZE_MAX_BIT_SIZE = 40;

    private static final BigInteger MAX_SAFE_INTEGER = BigInteger.ONE.shiftLeft(53).subtract(BigInteger.ONE);
    private static final BigInteger MIN_SAFE_INTEGER = MAX_SAFE_INTEGER.negate();
    private static final BigInteger INT32_MIN = BigInteger.ONE.shiftLeft(31).negate();
    private static final BigInteger INT32_MAX = BigInteger.ONE.shiftLeft(31).subtract(BigInteger.ONE);
    private static final BigInteger UINT32_MAX = BigInteger.ONE.shiftLeft(32).subtract(BigInteger.ONE);
    private static final BigInteger UINT8_MAX = BigInteger.valueOf(255);
    private static final BigInteger MAX_NUMBER_SHIFT = BigInteger.valueOf(31);
    private static final BigInteger MAX_POWER_OF_TWO_LITERAL = BigInteger.valueOf(53);
    private static final BigInteger MAX_POWER_OF_TWO_EXPONENT = BigInteger.valueOf(1023);
    private static final BigInteger MAX_SHIFT = BigInteger.valueOf(1024);

    private static final String PARAMETER_PREFIX = "_$p_";
    private static final String RUNTIME_PREFIX = "$zserio.";

    private static final Frame TOP_FRAME = new Frame("$value", ParameterSource.LOCAL, null);
    private static final Value INDEX_VALUE =
            Value.integer("_$index", PRECEDENCE_PRIMARY, false, BigInteger.ZERO, UINT32_MAX);

    private final java.util.function.Function<PackageSymbol, String> name;
    private int depth;
}
