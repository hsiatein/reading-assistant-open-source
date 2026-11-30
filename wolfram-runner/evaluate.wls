(* Driver lives outside Global`; all reader code is parsed without evaluation. *)
Begin["ReadingAssistant`"];
request = Import["request.json", "RawJSON"];
allowed = Import["allowed.json", "RawJSON"];
$HistoryLength = 0;
SetOptions[$Output, PageWidth -> Infinity];
fail[message_] := (Export["result.json", <|"ok" -> False, "detail" -> message|>, "RawJSON"]; Exit[0]);
short[expr_] := StringTake[ToString[expr, InputForm, PageWidth -> 100], UpTo[12000]];
held = Block[{$Context = "Global`", $ContextPath = {"System`", "Global`"}},
  Quiet[Check[ToExpression[request["code"], InputForm, HoldComplete], $Failed]]];
If[held === $Failed, fail["\:8bed\:6cd5\:65e0\:6548\:ff1b\:591a\:6761\:8bed\:53e5\:7528\:5206\:53f7\:5206\:9694\:ff0c\:51fd\:6570\:8c03\:7528\:4f7f\:7528\:65b9\:62ec\:53f7\:3002"]];
symbols = DeleteDuplicates[Cases[held, s_Symbol :> HoldComplete[s], {0, Infinity}, Heads -> True]];
name[HoldComplete[s_]] := SymbolName[Unevaluated[s]];
context[HoldComplete[s_]] := Context[Unevaluated[s]];
permitted[h_] := ((context[h] === "System`" && MemberQ[allowed, name[h]]) ||
  (context[h] === "Global`" && StringMatchQ[name[h], LetterCharacter ~~ (LetterCharacter | DigitCharacter)...]));
denied = Select[symbols, !permitted[#] &];
If[Length[denied] > 0, fail["\:5f53\:524d\:6570\:5b66\:63a5\:53e3\:672a\:5f00\:653e\:8fd9\:4e9b\:7b26\:53f7\:ff1a" <> StringRiffle[name /@ Take[denied, UpTo[12]], ", "]]];
figures = {}; outputs = {}; tex = {}; count = 0;
graphicQ[value_] := MemberQ[{Graphics, Graphics3D, Image, Legended}, Head[value]];
capture[value_] := Module[{file, exported},
  If[graphicQ[value],
    If[count < 4,
      count++; file = "figure-" <> ToString[count] <> ".png";
      exported = Quiet[Check[Export[file, value, "PNG", ImageResolution -> 110], $Failed]];
      If[exported =!= $Failed, AppendTo[figures, count], AppendTo[outputs, "\:56fe\:5f62\:5bfc\:51fa\:5931\:8d25\:3002"]]],
    If[value =!= Null && Length[outputs] < 64, AppendTo[outputs, short[value]];
      If[Length[tex] < 8 && !StringQ[value], AppendTo[tex, StringTake[ToString[TeXForm[value]], UpTo[12000]]]]]]];
started = AbsoluteTime[];
value = TimeConstrained[
  MemoryConstrained[
    Internal`InheritedBlock[{Print}, Unprotect[Print]; Clear[Print];
      Print[args___] := (Scan[capture, {args}]; Null); Protect[Print]; ReleaseHold[held]],
    768*1024*1024, $MemoryLimit], request["timeout_seconds"], $TimeLimit];
If[value === $TimeLimit, fail["\:8ba1\:7b97\:8fbe\:5230\:65f6\:95f4\:4e0a\:9650\:ff0c\:8bf7\:7f29\:5c0f\:95ee\:9898\:6216\:7b80\:5316\:8868\:8fbe\:5f0f\:3002"]];
If[value === $MemoryLimit, fail["\:8ba1\:7b97\:8fbe\:5230\:5185\:5b58\:4e0a\:9650\:ff0c\:8bf7\:7f29\:5c0f\:95ee\:9898\:3002"]];
If[value === $Aborted, fail["\:8ba1\:7b97\:5df2\:4e2d\:6b62\:3002"]];
capture[value];
variables = Take[Names["Global`*"], UpTo[40]];
vars = Map[Function[n, With[{v = ToExpression[n]}, <|"name" -> n, "type" -> ToString[Head[v]], "value" -> short[v]|>]], variables];
Export["result.json", <|"ok" -> True, "version" -> $Version,
  "output" -> StringRiffle[outputs, "\n\n"], "latex" -> tex,
  "figures" -> figures, "variables" -> vars, "seconds" -> N[AbsoluteTime[] - started]|>, "RawJSON"];
End[];
Quit[];
