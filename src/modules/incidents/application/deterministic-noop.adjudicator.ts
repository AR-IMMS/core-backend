import { Injectable } from '@nestjs/common';
import type {
  PairwiseAdjudicationDecision,
  PairwiseAdjudicatorPort,
} from '../contracts/incident-correlator.contract';

/** Deterministic-only placeholder until E7 COLA LLM pairwise adjudication is enabled. */
@Injectable()
export class DeterministicNoOpAdjudicator implements PairwiseAdjudicatorPort {
  adjudicate(): Promise<PairwiseAdjudicationDecision> {
    return Promise.resolve({
      shouldMerge: false,
      confidence: 1.0,
      reason: 'deterministic_only_mvp',
    });
  }
}
