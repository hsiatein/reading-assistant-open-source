"""Math-only language surface; also supplies lightweight offline editor hints."""
import re

# This is a deliberately explicit language subset, not an OS security boundary.
# No filesystem, networking, package loading, reflection or external evaluation.
SYMBOLS = set('''
Abs Accumulate AddTo All And AnyTrue Append AppendTo Apply ArcCos ArcCosh ArcCot ArcCoth ArcCsc ArcCsch ArcSec ArcSech ArcSin ArcSinh ArcTan ArcTanh
Array ArrayFlatten ArrayPlot Arrow Arrowheads Association Automatic Axes AxesLabel Axis Background BarChart BaseStyle Binomial Black Blank BlankNullSequence BlankSequence Block Blue Boole BooleanConvert BooleanMinimize
BoxRatios Boxed Brown C CDF Ceiling Center CharacterRange Chop Circle Clear Coefficient CoefficientList Collect ColorData Column Complex ComplexExpand CompoundExpression Condition ConditionalExpression Conjugate ConstantArray ContourPlot ContourPlot3D Contours Cos Cosh Cot Coth Count Cross Csc Csch Cuboid Curl Cyan
D DSolve DSolveValue Dashed Dashing DataRange Decrement Delete DeleteCases DeleteDuplicates Denominator DensityPlot Derivative Det Diagonal DiagonalMatrix Differences Dimensions Directive Disk Div Divide DivideBy Do Dot Drop E EdgeForm Eigenvalues Eigenvectors Eigensystem Element Ellipsoid EllipticE EllipticF EllipticK EllipticPi EllipticTheta EmptyRegion Equal Equivalent Erf Erfc Evaluate EvenQ Except Exp Expand ExpandAll ExpIntegralE ExpIntegralEi Exponent Extract FaceForm Factor FactorInteger FactorTerms Factorial Factorial2 False Fibonacci Filling FindFit FindInstance FindMaximum FindMinimum FindRoot First Fit Flatten Floor Fold FoldList FontFamily FontSize For Fourier FourierParameters Frame FrameLabel FromDigits Full FullForm FullSimplify Function GCD Gamma Gather GatherBy GeometricDistribution GoldenRatio Grad Graphics Graphics3D GraphicsColumn GraphicsGrid GraphicsRow Gray GrayLevel Greater GreaterEqual Green Grid GridLines HammingWindow HankelH1 HankelH2 Head HermiteH Histogram Hold HoldComplete HoldForm Hue Hypergeometric0F1 Hypergeometric1F1 Hypergeometric2F1 I Identity IdentityMatrix If Im ImageSize ImplicitRegion In Increment Inequality Infinity Inset Integer IntegerQ Integers Integrate Interpolation InterpolationOrder InterpolatingFunction Intersection Interval Inverse InverseFourier InverseFunction InverseLaplaceTransform Join KroneckerDelta KroneckerProduct Kurtosis LCM LaguerreL LaplaceTransform Large Last LegendreP LegendreQ Length Less LessEqual Line LinearModelFit LinearSolve List ListContourPlot ListDensityPlot ListLinePlot ListPlot ListPlot3D Log Log10 Log2 LogLogPlot LogPlot Lookup Magenta Map MapIndexed MapThread MatrixExp MatrixForm MatrixPower MatrixRank MatrixPlot Max MaxValue Mean Median Medium Mesh Min MinMax MinValue Mod Module Most N NDSolve NDSolveValue NIntegrate NMaximize NMinimize NSolve Nearest Nest NestList None Norm Normal NormalDistribution Not Null NullSpace Number NumberForm NumberQ Numerator NumericQ OddQ Opacity Orange Or Ordering Outer ParametricPlot ParametricPlot3D Part Partition Pattern PatternTest Pause Permutations Piecewise Pi Pink Plot Plot3D PlotLabel PlotLabels PlotLegends PlotPoints PlotRange PlotRangePadding PlotStyle Plus Point PointSize Polygon PolynomialGCD PolynomialLCM PolynomialQ PolynomialQuotient PolynomialRemainder Power PreDecrement PreIncrement Prepend Print Probability Product Purple Quantity QuantityMagnitude Quiet Quotient RandomChoice RandomInteger RandomReal RandomSample RandomVariate Range Rational Rationalize Re Real Reals Rectangle Red Reduce Refine Region RegionMeasure Replace ReplaceAll ReplaceRepeated Rescale Return Reverse Riffle Root RootReduce Rotate RotationMatrix Round Row RowReduce Rule RuleDelayed SameQ Scale Sec Sech Select Sequence Series SeriesCoefficient Set SetDelayed Show Sign Simplify Sin Sinh Skewness Slot SlotSequence Small Solve Sort SortBy SparseArray Sphere Sqrt StandardDeviation StirlingS1 StirlingS2 String StringJoin StringLength StringTake Style Subdivide Subscript Subsets Subtract SubtractFrom Sum Superscript SurfaceGraphics Switch Table TableForm Take Tan Tanh TaylorDistribution TensorProduct Thick Thickness Thin Thread Through Times TimesBy Together Total Tr Transpose Triangle True Tuples Unequal Union UnitStep UnitVector Unevaluated UniformDistribution UnsameQ Variance VectorAngle VectorPlot VectorPlot3D Which While White With Yellow Zeta BesselJ BesselY BesselI BesselK AiryAi AiryBi ChebyshevT ChebyshevU Sinc SphericalBesselJ SphericalBesselY SphericalHarmonicY TeXForm TraditionalForm InputForm Infinity DirectedInfinity ComplexInfinity Indeterminate Missing TrueQ FalseQ AssociationMap KeyValueMap Keys Values Lookup Key TakeLargest TakeSmallest Precision Accuracy WorkingPrecision AccuracyGoal PrecisionGoal MaxIterations Assumptions GenerateConditions Method InterpolationOrder Exclusions ScalingFunctions PlotTheme Joined ImagePadding AspectRatio RecursionLimit MaxRecursion MinRecursion PerformanceGoal"
'''.replace('"', '').split())
# Clear is useful locally, but its reflective forms are excluded along with other
# symbol-introspection APIs; a fresh kernel already clears every run.
SYMBOLS.discard('Clear')
SYMBOLS.discard('TaylorDistribution')
SYMBOLS.update('''
Limit DiscreteLimit Direction DirectionalInfinity SeriesData Normal Cases Position SelectFirst DeleteDuplicatesBy
BSplineCurve BSplineFunction BSplineBasis BSplineSurface BezierCurve BezierFunction BezierSurface SplineKnots SplineDegree SplineWeights
SingularValueList SingularValueDecomposition QRDecomposition LUDecomposition CholeskyDecomposition PseudoInverse LeastSquares MatrixLog Orthogonalize
RootSum Resultant Discriminant GroebnerBasis FactorTermsList CoefficientArrays PolynomialReduce SeedRandom BlockRandom
Legended LegendLabel LegendLayout Placed Lighter Darker MaxPoints PlotMarkers Markers Ticks FrameTicks TicksStyle FrameTicksStyle LabelStyle
LogLinearPlot ListLogPlot ListLogLogPlot ListLogLinearPlot BodePlot NyquistPlot TransferFunctionModel StateSpaceModel
'''.split())

SIGNATURES = {
    'Integrate': ('Integrate[f, x] / Integrate[f, {x, a, b}]', ['f', 'x / {x, a, b}'], '符号积分；可用 Assumptions 指定参数条件。'),
    'NIntegrate': ('NIntegrate[f, {x, a, b}]', ['f', '{x, a, b}'], '数值积分。'),
    'D': ('D[f, x] / D[f, {x, n}]', ['f', 'x / {x, n}'], '求导；n 为阶数。'),
    'Solve': ('Solve[eqns, vars, domain]', ['eqns', 'vars', 'domain'], '求方程的精确解；等式使用 ==。'),
    'Reduce': ('Reduce[expr, vars, domain]', ['expr', 'vars', 'domain'], '求满足方程、不等式的完整条件。'),
    'DSolveValue': ('DSolveValue[eqns, y[x], x]', ['eqns', 'y[x]', 'x'], '求微分方程的符号解。'),
    'NDSolveValue': ('NDSolveValue[eqns, y, {x, a, b}]', ['eqns', 'y', '{x, a, b}'], '求微分方程的数值解。'),
    'Plot': ('Plot[f, {x, xmin, xmax}, options]', ['f', '{x, xmin, xmax}', 'options'], '绘制二维函数；作为最后一个表达式或传给 Print 显示。'),
    'Plot3D': ('Plot3D[f, {x, xmin, xmax}, {y, ymin, ymax}, options]', ['f', '{x, xmin, xmax}', '{y, ymin, ymax}', 'options'], '绘制三维曲面，返回静态图片。'),
    'Table': ('Table[expr, {i, imin, imax, step}]', ['expr', '{i, imin, imax, step}'], '生成列表，数组下标从 1 开始。'),
    'Simplify': ('Simplify[expr, assumptions]', ['expr', 'assumptions'], '在给定条件下化简表达式。'),
    'FullSimplify': ('FullSimplify[expr, assumptions]', ['expr', 'assumptions'], '尝试更广的变换；复杂输入可能达到时限。'),
    'N': ('N[expr, digits]', ['expr', 'digits'], '数值近似；默认机器精度。'),
    'Print': ('Print[expr, ...]', ['expr'], '显示文本、公式或图形；最多保存 4 幅图。'),
    'Eigenvalues': ('Eigenvalues[m]', ['m'], '求矩阵的特征值。'),
    'LinearSolve': ('LinearSolve[m, b]', ['m', 'b'], '求线性方程 m.x == b。'),
    'Series': ('Series[f, {x, x0, n}]', ['f', '{x, x0, n}'], '求 x0 附近的级数展开。'),
}


def analysis(body):
    code = body.get('code', '')
    lines = code.split('\n')
    line = max(1, min(len(lines), int(body.get('line', 1))))
    column = max(0, min(len(lines[line - 1]), int(body.get('column', 0))))
    before = '\n'.join(lines[:line - 1] + [lines[line - 1][:column]])
    kind = body.get('kind')
    names = set(re.findall(r'\b([a-zA-Z][a-zA-Z0-9]*)\s*(?:\[[^\n]*?\])?\s*(?::=|=(?!=))', code))
    if kind == 'complete':
        match = re.search(r'[a-zA-Z][a-zA-Z0-9]*$', before)
        prefix = match.group(0) if match else ''
        return {'items': [{'label': n, 'type': 'function' if n in SYMBOLS else 'instance', 'detail': SIGNATURES.get(n, ('Wolfram Language',))[0]}
                          for n in sorted(SYMBOLS | names) if n.startswith(prefix)][:80]}
    if kind == 'signature':
        stack = []
        # Hints only, never used for execution or security validation.
        cleaned = re.sub(r'"(?:\\.|[^"\\])*"|\(\*.*?\*\)', lambda m: ' ' * len(m.group()), before, flags=re.S)
        for m in re.finditer(r'([a-zA-Z][a-zA-Z0-9]*)\[|([\[\]{},])', cleaned):
            if m.group(1): stack.append([m.group(1), 0])
            elif m.group(2) in '[{': stack.append(['', 0])
            elif m.group(2) in ']}':
                if stack: stack.pop()
            elif stack: stack[-1][1] += 1
        name, active = next((item for item in reversed(stack) if item[0]), ('', 0))
        s = SIGNATURES.get(name)
        return {'signatures': [{'label': s[0], 'parameters': s[1], 'active': min(active, len(s[1]) - 1), 'doc': s[2]}] if s else []}
    if kind in ('hover', 'definition'):
        a = re.search(r'[a-zA-Z][a-zA-Z0-9]*$', lines[line - 1][:column])
        b = re.match(r'[a-zA-Z0-9]*', lines[line - 1][column:])
        name = (a.group() if a else '') + b.group()
        if kind == 'hover':
            s = SIGNATURES.get(name)
            return {'info': [{'label': s[0], 'doc': s[2]}] if s else []}
        for i, text in enumerate(lines):
            match = re.match(r'\s*(' + re.escape(name) + r')(?:\[.*?\])?\s*(?::=|=(?!=))', text) if name else None
            if match: return {'targets': [{'name': name, 'line': i + 1, 'column': match.start(1)}]}
        return {'targets': []}
    return {'unavailable': True, 'detail': 'Wolfram 内置函数补全与常用参数提示；语法在运行时检查。'}
