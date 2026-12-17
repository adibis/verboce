-- SPDX-License-Identifier: MIT

import LHL.Notation
import LHL.WfCheck
import LHL.WP.WPHelpers
import LHL.WP.WPSoundAndComplete
import LHL.Interp.Entry

namespace RnicSim.RateLimiter

open LHL LHL.WP LHL.Interp

/-! ## Encoding

`cut` (op 0) and `raise` (op 1) of rate_limiter.zig, as the body of `main`.
Fields are globals. Every u32 operation that Zig checks is an ASSERT. The
timestamps and byte count are left out: neither function reads them. For
`raise` the caller has already counted the step, as both callers do. -/

def main : Proc where
  params := []
  locals := ["share", "step", "most", "least"]
  body :=
    IF (G "op" ==? 0)
      (G "target" ::= G "rate" ;;
       "share" ::= G "rate" * G "alpha" / 65536 ;;
       ASSERT (V "share" <? 4294967296) ;;
       ASSERT (V "share" / 2 <=? G "rate") ;;
       G "rate" ::= G "rate" - V "share" / 2 ;;
       WHEN (G "rate" <? 4096) (G "rate" ::= 4096) ;;
       ASSERT (G "alpha" <=? 65536) ;;
       G "alpha" ::= G "alpha" + (65536 - G "alpha") / 16)
      ("most" ::= G "ts" ;;
       "least" ::= G "bs" ;;
       WHEN (G "ts" <? G "bs") ("most" ::= G "bs" ;; "least" ::= G "ts") ;;
       "step" ::= 0 ;;
       WHEN (V "most" >=? 5)
         (IF (V "least" >? 5) ("step" ::= 8192) ("step" ::= 2048)) ;;
       ASSERT (G "target" + V "step" <? 4294967296) ;;
       G "target" ::= G "target" + V "step" ;;
       WHEN (G "target" >? 65536) (G "target" ::= 65536) ;;
       ASSERT (G "rate" + G "target" + 1 <? 4294967296) ;;
       G "rate" ::= (G "rate" + G "target" + 1) / 2 ;;
       WHEN (G "rate" ==? 65536) (G "target" ::= 65536 ;; G "alpha" ::= 65536))

def prog : Program where
  ints := ["op", "rate", "target", "alpha", "ts", "bs"]
  arrays := []
  procs := [("main", main)]
  main := "main"

example : checkProgram prog = true := by decide

/-! ## Specification

The bounds the source relies on hold before and after. A cut never raises
the rate and a raise never lowers it. Once five steps have passed, a raise
below line rate gets strictly closer, which is why recovery ends. -/

def Bounds (rate target alpha : Int) : Prop :=
  4096 ≤ rate ∧ rate ≤ target ∧ target ≤ 65536 ∧ 0 ≤ alpha ∧ alpha ≤ 65536

def spec : Spec where
  pre := fun σ => Bounds (σ.gv "rate") (σ.gv "target") (σ.gv "alpha") ∧
    0 ≤ σ.gv "ts" ∧ 0 ≤ σ.gv "bs"
  post := fun σ e =>
    Bounds (e.state.gv "rate") (e.state.gv "target") (e.state.gv "alpha") ∧
    (σ.gv "op" = 0 → e.state.gv "rate" ≤ σ.gv "rate" ∧ e.state.gv "target" = σ.gv "rate") ∧
    (σ.gv "op" ≠ 0 → σ.gv "rate" ≤ e.state.gv "rate") ∧
    (σ.gv "op" ≠ 0 → (5 ≤ σ.gv "ts" ∨ 5 ≤ σ.gv "bs") → σ.gv "rate" < 65536 →
      σ.gv "rate" < e.state.gv "rate")

/-! ## Checks -/

def input (op rate target alpha ts bs : Int) : State :=
  mkEntry prog (vals [("op", op), ("rate", rate), ("target", target), ("alpha", alpha), ("ts", ts), ("bs", bs)]) (arrs [])

def result (σ : State) : Option (Int × Int × Int) :=
  match runMain prog 100 σ [] with
  | .done (.ok e, _) => some (e.state.gv "rate", e.state.gv "target", e.state.gv "alpha")
  | _ => none

example : result (input 0 65536 65536 65536 0 0) = some (32768, 65536, 65536) := by decide
example : result (input 1 32768 65536 65536 1 0) = some (49152, 65536, 65536) := by decide
example : result (input 1 32768 32768 100 5 0) = some (33792, 34816, 100) := by decide

/-! ## Proof -/

theorem rate_ok : Holds spec prog := by
  refine holds_of_specs (specs := []) (by intro p s hs; simp [specOf] at hs) ⟨_, rfl, fun σ₀ _ hpre => ?_⟩
  obtain ⟨⟨h1, h2, h3, h4, h5⟩, h6, h7⟩ := hpre
  have hp0 : 0 ≤ σ₀.gv "rate" * σ₀.gv "alpha" := Int.mul_nonneg (by omega) h4
  have hp1 : σ₀.gv "rate" * σ₀.gv "alpha" ≤ σ₀.gv "rate" * 65536 :=
    Int.mul_le_mul_of_nonneg_left h5 (by omega)
  simp only [main, spec, Bounds]
  wp_eval at h1 h2 h3 h4 h5 h6 h7 hp0 hp1
  wp_vc
  all_goals wp_arith

end RnicSim.RateLimiter
