-- SPDX-License-Identifier: MIT

import LHL.Notation
import LHL.WfCheck
import LHL.WP.WPHelpers
import LHL.WP.WPSoundAndComplete
import LHL.Interp.Entry

namespace RnicSim.PsnDistance

open LHL LHL.WP LHL.Interp

/-! ## Encoding

`advance` then `distance`, psn.zig: u24 wrapping arithmetic, then the bits
read as a signed 24-bit number. -/

def main : Proc where
  params := []
  locals := ["a"]
  body :=
    "a" ::= (G "b" + G "d") % 16777216 ;;
    G "r" ::= (V "a" - G "b") % 16777216 ;;
    WHEN (G "r" >=? 8388608) (G "r" ::= G "r" - 16777216)

def prog : Program where
  ints := ["b", "d", "r"]
  arrays := []
  procs := [("main", main)]
  main := "main"

example : checkProgram prog = true := by decide

/-! ## Specification

From any starting number, a step of less than half the number space in
either direction is measured as exactly that step, wrap or no wrap. -/

def spec : Spec where
  pre := fun σ => 0 ≤ σ.gv "b" ∧ σ.gv "b" < 16777216 ∧ -8388608 ≤ σ.gv "d" ∧ σ.gv "d" < 8388608
  post := fun σ e => e.state.gv "r" = σ.gv "d"

/-! ## Checks -/

def result (b d : Int) : Option Int :=
  match runMain prog 100 (mkEntry prog (vals [("b", b), ("d", d)]) (arrs [])) [] with
  | .done (.ok e, _) => some (e.state.gv "r")
  | _ => none

example : result 16777215 2 = some 2 := by decide
example : result 0 (-1) = some (-1) := by decide
example : result 5 8388608 = some (-8388608) := by decide

/-! ## Proof -/

theorem psn_ok : Holds spec prog := by
  refine holds_of_specs (specs := []) (by intro p s hs; simp [specOf] at hs) ⟨_, rfl, fun σ₀ _ hpre => ?_⟩
  obtain ⟨h1, h2, h3, h4⟩ := hpre
  simp only [main, spec]
  wp_eval at h1 h2 h3 h4
  wp_vc
  all_goals wp_arith

end RnicSim.PsnDistance
