-- SPDX-License-Identifier: MIT

import LHL.Notation
import LHL.WfCheck
import LHL.WP.WPHelpers
import LHL.WP.WPSoundAndComplete
import LHL.Interp.Entry

namespace RnicSim.MarkChance

open LHL LHL.WP LHL.Interp

/-! ## Encoding

`Port.markChance` and the running total in `Port.admit`, network_switch.zig.
Every u32 operation that Zig checks is an ASSERT. -/

def main : Proc where
  params := []
  locals := ["highest"]
  body :=
    G "chance" ::= 0 ;;
    WHEN (G "bytes" >? G "low")
      (IF (G "bytes" >? G "high")
        (G "chance" ::= 65536)
        (ASSERT (G "percent" * 65536 <? 4294967296) ;;
         "highest" ::= G "percent" * 65536 / 100 ;;
         G "chance" ::= V "highest" * (G "bytes" - G "low") / (G "high" - G "low") ;;
         ASSERT (G "chance" <? 4294967296))) ;;
    ASSERT (G "owed" + G "chance" <? 4294967296) ;;
    G "owed" ::= G "owed" + G "chance" ;;
    G "marked" ::= 0 ;;
    WHEN (G "owed" >=? 65536)
      (G "owed" ::= G "owed" - 65536 ;; G "marked" ::= 1)

def prog : Program where
  ints := ["bytes", "low", "high", "percent", "owed", "chance", "marked"]
  arrays := []
  procs := [("main", main)]
  main := "main"

example : checkProgram prog = true := by decide

/-! ## Specification

For every setting the language accepts: no fault, a chance between nothing
and certainty, less than one mark left owing, never a mark at or below the
low threshold unless one was owed, always a mark above the high one. -/

def spec : Spec where
  pre := fun σ => 0 ≤ σ.gv "bytes" ∧ 0 ≤ σ.gv "low" ∧ σ.gv "low" ≤ σ.gv "high" ∧
    0 ≤ σ.gv "percent" ∧ σ.gv "percent" ≤ 100 ∧ 0 ≤ σ.gv "owed" ∧ σ.gv "owed" < 65536
  post := fun σ e =>
    0 ≤ e.state.gv "chance" ∧ e.state.gv "chance" ≤ 65536 ∧
    0 ≤ e.state.gv "owed" ∧ e.state.gv "owed" < 65536 ∧
    (σ.gv "bytes" ≤ σ.gv "low" → e.state.gv "marked" = 0) ∧
    (σ.gv "high" < σ.gv "bytes" → e.state.gv "marked" = 1)

/-! ## Checks -/

def input (bytes low high percent owed : Int) : State :=
  mkEntry prog (vals [("bytes", bytes), ("low", low), ("high", high), ("percent", percent), ("owed", owed)]) (arrs [])

def result (σ : State) : Option (Int × Int × Int) :=
  match runMain prog 100 σ [] with
  | .done (.ok e, _) => some (e.state.gv "chance", e.state.gv "owed", e.state.gv "marked")
  | _ => none

example : result (input 10000 5000 15000 40 0) = some (13107, 13107, 0) := by decide
example : result (input 5000 5000 5000 100 7) = some (0, 7, 0) := by decide
example : result (input 5001 5000 5000 0 7) = some (65536, 7, 1) := by decide

/-! ## Proof -/

theorem mark_ok : Holds spec prog := by
  refine holds_of_specs (specs := []) (by intro p s hs; simp [specOf] at hs) ⟨_, rfl, fun σ₀ _ hpre => ?_⟩
  obtain ⟨h1, h2, h3, h4, h5, h6, h7⟩ := hpre
  have hq : σ₀.gv "low" < σ₀.gv "bytes" → σ₀.gv "bytes" ≤ σ₀.gv "high" →
      0 ≤ σ₀.gv "percent" * 65536 / 100 * (σ₀.gv "bytes" - σ₀.gv "low") / (σ₀.gv "high" - σ₀.gv "low") ∧
      σ₀.gv "percent" * 65536 / 100 * (σ₀.gv "bytes" - σ₀.gv "low") / (σ₀.gv "high" - σ₀.gv "low") ≤ 65536 := by
    intro ha hb
    have hn : 0 ≤ σ₀.gv "percent" * 65536 / 100 := by omega
    have hm : σ₀.gv "percent" * 65536 / 100 ≤ 65536 := by omega
    generalize σ₀.gv "percent" * 65536 / 100 = p at hn hm ⊢
    constructor
    · exact Int.ediv_nonneg (Int.mul_nonneg hn (by omega)) (by omega)
    · refine Int.le_trans (Int.ediv_le_ediv (by omega)
        (Int.mul_le_mul_of_nonneg_left (show _ ≤ σ₀.gv "high" - σ₀.gv "low" by omega) hn)) ?_
      rw [Int.mul_ediv_cancel _ (by omega)]
      exact hm
  simp only [main, spec]
  wp_eval at h1 h2 h3 h4 h5 h6 h7 hq
  generalize hc : σ₀.glob.vars "percent" * 65536 / 100 * (σ₀.glob.vars "bytes" - σ₀.glob.vars "low") /
    (σ₀.glob.vars "high" - σ₀.glob.vars "low") = q at hq
  wp_vc
  simp only [hc]
  all_goals omega

end RnicSim.MarkChance
