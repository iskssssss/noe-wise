package com.skillforge.core.workflow.execution;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/** 条件安全子集的唯一编译器；只读取 state/extracted，运行阶段不再解析文本。 */
public final class WorkflowCondition {
    private WorkflowCondition() {}

    public sealed interface Expression permits Reference, Comparison, Junction, Negation {
        boolean test(Map<String, Object> state, Map<String, Object> extracted);
    }

    /** 空条件表示默认边；非空条件必须完整匹配语法，不能忽略尾部文本。 */
    public static Expression compile(String source) {
        if (isDefault(source)) return null;
        var parser = new Parser(source);
        boolean negate = false;
        while (parser.consume("!")) negate = !negate;
        Expression expression = parser.or();
        parser.space();
        if (parser.position != source.length()) throw parser.invalid("存在多余文本或不支持的运算符");
        return negate ? new Negation(expression) : expression;
    }

    static boolean isDefault(Object source) {
        return source == null || source instanceof String text && text.isBlank();
    }

    /** 调用边界将语法错误映射为字段问题或422，技术异常不在此捕获。 */
    public static final class SyntaxException extends IllegalArgumentException {
        private SyntaxException(int position, String reason) {
            super("条件表达式第 " + (position + 1) + " 个字符：" + reason);
        }
    }

    private record Reference(boolean fromExtracted, List<String> path) implements Expression {
        Object value(Map<String, Object> state, Map<String, Object> extracted) {
            Object value = fromExtracted ? extracted : state;
            for (String part : path) {
                if (!(value instanceof Map<?, ?> map)) return null;
                value = map.get(part);
            }
            return value;
        }

        @Override public boolean test(Map<String, Object> state, Map<String, Object> extracted) {
            Object value = value(state, extracted);
            return value != null && !Boolean.FALSE.equals(value);
        }
    }

    private record Negation(Expression expression) implements Expression {
        @Override public boolean test(Map<String, Object> state, Map<String, Object> extracted) {
            return !expression.test(state, extracted);
        }
    }

    private record Junction(boolean all, List<Expression> expressions) implements Expression {
        @Override public boolean test(Map<String, Object> state, Map<String, Object> extracted) {
            for (var expression : expressions) {
                if (expression.test(state, extracted) != all) return !all;
            }
            return all;
        }
    }

    private enum Operator {
        GE(">="), LE("<="), EQ("=="), NE("!="), GT(">"), LT("<"),
        CONTAINS("contains"), MATCHES("matches"), IN("in");
        private final String token;
        Operator(String token) { this.token = token; }
    }

    private record Comparison(Reference reference, Operator operator, Object right, Pattern pattern)
            implements Expression {
        @Override public boolean test(Map<String, Object> state, Map<String, Object> extracted) {
            Object left = reference.value(state, extracted);
            return switch (operator) {
                case EQ -> equalValues(left, right);
                case NE -> !equalValues(left, right);
                case GT, GE, LT, LE -> {
                    int comparison;
                    if (left instanceof Number l && right instanceof Number r) {
                        comparison = new BigDecimal(l.toString()).compareTo(new BigDecimal(r.toString()));
                    } else if (left instanceof String l && right instanceof String r) {
                        comparison = l.compareTo(r);
                    } else yield false;
                    yield switch (operator) {
                        case GT -> comparison > 0;
                        case GE -> comparison >= 0;
                        case LT -> comparison < 0;
                        default -> comparison <= 0;
                    };
                }
                case CONTAINS -> left instanceof List<?> list
                        ? right != null && list.stream().anyMatch(item -> equalValues(item, right))
                        : left instanceof String text && right != null && text.contains(String.valueOf(right));
                case MATCHES -> left != null && pattern != null && pattern.matcher(String.valueOf(left)).find();
                case IN -> right instanceof List<?> list && list.stream().anyMatch(item -> equalValues(item, left));
            };
        }
    }

    private static boolean equalValues(Object left, Object right) {
        if (left instanceof Number l && right instanceof Number r) {
            return new BigDecimal(l.toString()).compareTo(new BigDecimal(r.toString())) == 0;
        }
        return Objects.equals(left, right);
    }

    /** 按现有 BNF 递归下降；引号和数组由各自语法消费，不按字符分割字面量。 */
    private static final class Parser {
        private static final Pattern PATH = Pattern.compile("(state|extracted)\\.([a-zA-Z_][a-zA-Z0-9_]*(?:\\.[a-zA-Z_][a-zA-Z0-9_]*)*)");
        private static final Pattern NUMBER = Pattern.compile("-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?");
        private final String source;
        private int position;

        private Parser(String source) { this.source = source; }

        private Expression or() {
            var expressions = new ArrayList<Expression>();
            expressions.add(and());
            while (consume("||")) expressions.add(and());
            return expressions.size() == 1 ? expressions.getFirst() : new Junction(false, List.copyOf(expressions));
        }

        private Expression and() {
            var expressions = new ArrayList<Expression>();
            expressions.add(unit());
            while (consume("&&")) expressions.add(unit());
            return expressions.size() == 1 ? expressions.getFirst() : new Junction(true, List.copyOf(expressions));
        }

        private Expression unit() {
            if (!consume("${")) throw invalid("左侧变量须写为 ${state.字段} 或 ${extracted.字段}");
            int end = source.indexOf('}', position);
            if (end < 0) throw invalid("变量占位符缺少 }");
            var path = PATH.matcher(source.substring(position, end));
            if (!path.matches()) throw invalid("${...} 只允许 state/extracted 对象点路径，比较运算须写在 } 外");
            var reference = new Reference(path.group(1).equals("extracted"), List.of(path.group(2).split("\\.")));
            position = end + 1;
            for (var operator : Operator.values()) {
                if (!consume(operator.token)) continue;
                Object right = literal();
                Pattern pattern = null;
                if (operator == Operator.MATCHES && right != null) {
                    try { pattern = Pattern.compile(String.valueOf(right)); }
                    catch (PatternSyntaxException rejected) { throw invalid("matches 右侧正则表达式无效"); }
                }
                return new Comparison(reference, operator, right, pattern);
            }
            return reference;
        }

        private Object literal() {
            space();
            if (position == source.length()) throw invalid("缺少右侧固定值");
            char c = source.charAt(position);
            if (c == '"' || c == '\'') return string();
            if (consume("[")) {
                var values = new ArrayList<Object>();
                if (!consume("]")) {
                    do { values.add(literal()); } while (consume(","));
                    if (!consume("]")) throw invalid("数组字面量缺少 ]");
                }
                return Collections.unmodifiableList(values);
            }
            if (consume("true")) return true;
            if (consume("false")) return false;
            if (consume("null")) return null;
            var number = NUMBER.matcher(source).region(position, source.length());
            if (number.lookingAt()) {
                position = number.end();
                try { return new BigDecimal(number.group()); }
                catch (NumberFormatException rejected) { throw invalid("数字字面量无效"); }
            }
            throw invalid("右侧须为带引号文本、数字、布尔值、null 或数组，不支持变量与函数");
        }

        private String string() {
            char quote = source.charAt(position++);
            var value = new StringBuilder();
            while (position < source.length()) {
                char c = source.charAt(position++);
                if (c == quote) return value.toString();
                if (c != '\\') { value.append(c); continue; }
                if (position == source.length()) throw invalid("文本转义未结束");
                char escaped = source.charAt(position++);
                switch (escaped) {
                    case '"', '\'', '\\', '/' -> value.append(escaped);
                    case 'b' -> value.append('\b');
                    case 'f' -> value.append('\f');
                    case 'n' -> value.append('\n');
                    case 'r' -> value.append('\r');
                    case 't' -> value.append('\t');
                    case 'u' -> {
                        if (position + 4 > source.length()) throw invalid("Unicode 转义须为4位十六进制数");
                        String hex = source.substring(position, position + 4);
                        if (!hex.matches("[0-9a-fA-F]{4}")) throw invalid("Unicode 转义须为4位十六进制数");
                        value.append((char) Integer.parseInt(hex, 16));
                        position += 4;
                    }
                    default -> throw invalid("不支持的文本转义，请将反斜杠写为 \\\\");
                }
            }
            throw invalid("文本字面量缺少结束引号");
        }

        private boolean consume(String token) {
            space();
            if (!source.startsWith(token, position)) return false;
            position += token.length();
            return true;
        }

        private void space() {
            while (position < source.length() && Character.isWhitespace(source.charAt(position))) position++;
        }

        private SyntaxException invalid(String reason) { return new SyntaxException(position, reason); }
    }
}
