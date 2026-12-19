import type { RecentQueryRepo } from '../db/repositories/RecentQueryRepo.ts';
import type { RecentFieldValueRepo } from '../db/repositories/RecentFieldValueRepo.ts';
import type { AuditRepo } from '../db/repositories/AuditRepo.ts';
import type { AgentReadLogRepo } from '../db/repositories/AgentReadLogRepo.ts';
import type { AgentSessionRepo } from '../db/repositories/AgentSessionRepo.ts';
import type { AgentProposalRepo } from '../db/repositories/AgentProposalRepo.ts';
import type { AgentNoteProposalRepo } from '../db/repositories/AgentNoteProposalRepo.ts';
import type { AppStateService } from './AppStateService.ts';

const MAINTENANCE_KEY = 'maintenance.lastRunAt';
const INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
const RECENT_RETENTION_DAYS = 30;
const AUDIT_RETENTION_DAYS = 90;
const AGENT_READ_LOG_RETENTION_DAYS = 90;
/** Ended sessions go with the log they group (X27 §16.2); a live one never does. */
const AGENT_SESSION_RETENTION_DAYS = 90;
/** Decided Proposals are kept as long as the log that explains them (X28 §2). */
const AGENT_PROPOSAL_RETENTION_DAYS = 90;
/** Decided and expired Note Proposals go 90 days after `decided_at`, as X28's do; Notes themselves are never pruned (X31 §2). */
const AGENT_NOTE_PROPOSAL_RETENTION_DAYS = 90;

export class MaintenanceService {
  private recentRepo: RecentQueryRepo;
  private recentFieldValueRepo: RecentFieldValueRepo;
  private auditRepo: AuditRepo;
  private agentReadLogRepo: AgentReadLogRepo;
  private agentSessionRepo: Pick<AgentSessionRepo, 'deleteEndedOlderThan'>;
  private agentProposalRepo: Pick<AgentProposalRepo, 'expireDue' | 'deleteDecidedOlderThan'>;
  private agentNoteProposalRepo: Pick<AgentNoteProposalRepo, 'expireDue' | 'deleteDecidedOlderThan'>;
  private checkpoint: () => void;
  constructor(deps: {
    recentRepo: RecentQueryRepo;
    recentFieldValueRepo: RecentFieldValueRepo;
    auditRepo: AuditRepo;
    agentReadLogRepo: AgentReadLogRepo;
    agentSessionRepo: Pick<AgentSessionRepo, 'deleteEndedOlderThan'>;
    agentProposalRepo: Pick<AgentProposalRepo, 'expireDue' | 'deleteDecidedOlderThan'>;
    agentNoteProposalRepo: Pick<AgentNoteProposalRepo, 'expireDue' | 'deleteDecidedOlderThan'>;
    /** Flushes purged pages out of the WAL; owns reporting a blocked checkpoint. */
    checkpoint: () => void;
  }) {
    this.recentRepo = deps.recentRepo;
    this.recentFieldValueRepo = deps.recentFieldValueRepo;
    this.auditRepo = deps.auditRepo;
    this.agentReadLogRepo = deps.agentReadLogRepo;
    this.agentSessionRepo = deps.agentSessionRepo;
    this.agentProposalRepo = deps.agentProposalRepo;
    this.agentNoteProposalRepo = deps.agentNoteProposalRepo;
    this.checkpoint = deps.checkpoint;
  }

  runIfNeeded(appState: Pick<AppStateService, 'get' | 'set'>): void {
    const lastRun = appState.get<string>(MAINTENANCE_KEY);
    const now = Date.now();

    if (lastRun !== null) {
      const lastRunMs = new Date(lastRun).getTime();
      if (now - lastRunMs < INTERVAL_MS) return;
    }

    this.purgeExpired(now);
    this.checkpoint();
    appState.set(MAINTENANCE_KEY, new Date(now).toISOString());
  }

  private purgeExpired(now: number): void {
    this.recentRepo.deleteOlderThan(RECENT_RETENTION_DAYS);
    this.recentFieldValueRepo.deleteOlderThan(RECENT_RETENTION_DAYS);
    this.auditRepo.deleteOlderThan(AUDIT_RETENTION_DAYS);
    this.agentReadLogRepo.deleteOlderThan(AGENT_READ_LOG_RETENTION_DAYS);
    this.agentSessionRepo.deleteEndedOlderThan(AGENT_SESSION_RETENTION_DAYS);
    // Expired first, so a Proposal past its 30 days starts its 90 from today rather than lingering open.
    this.agentProposalRepo.expireDue(new Date(now).toISOString());
    this.agentProposalRepo.deleteDecidedOlderThan(AGENT_PROPOSAL_RETENTION_DAYS);
    // The same order for Note Proposals: one past its 30 days is expired today, then counts its 90.
    this.agentNoteProposalRepo.expireDue(new Date(now).toISOString());
    this.agentNoteProposalRepo.deleteDecidedOlderThan(AGENT_NOTE_PROPOSAL_RETENTION_DAYS);
  }
}
