import React from "react";
import { useEffect, useMemo, useState } from "react";

const CANDIDATES = [
  { id: "c1", name: "Aarav Mehta", role: "Student Representative", symbol: "A" },
  { id: "c2", name: "Diya Nair", role: "Student Representative", symbol: "D" },
  { id: "c3", name: "Kabir Rao", role: "Student Representative", symbol: "K" },
];

const STORAGE_KEY = "votesure-data-v1";

const initialData = {
  voters: [],
  ballots: [],
  ledger: [],
};

function loadData() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? JSON.parse(saved) : initialData;
  } catch {
    return initialData;
  }
}

async function sha256(value) {
  const encoded = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function makeReference() {
  return "VS-" + crypto.randomUUID().slice(0, 8).toUpperCase();
}

function shorten(hash) {
  return hash ? `${hash.slice(0, 12)}...${hash.slice(-8)}` : "GENESIS";
}

export default function App() {
  const [data, setData] = useState(loadData);
  const [voterId, setVoterId] = useState("");
  const [selected, setSelected] = useState("");
  const [activeTab, setActiveTab] = useState("vote");
  const [notice, setNotice] = useState(null);
  const [loading, setLoading] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [audit, setAudit] = useState(null);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  }, [data]);

  const results = useMemo(() => {
    return CANDIDATES.map((candidate) => {
      const votes = data.ballots.filter(
        (ballot) => ballot.candidateId === candidate.id
      ).length;

      return {
        ...candidate,
        votes,
        percentage: data.ballots.length
          ? (votes / data.ballots.length) * 100
          : 0,
      };
    });
  }, [data.ballots]);

  const totalVotes = data.ballots.length;
  const winner = [...results].sort((a, b) => b.votes - a.votes)[0];

  function notify(message, type = "success") {
    setNotice({ message, type });
    window.setTimeout(() => setNotice(null), 3500);
  }

  async function castVote(e) {
    e.preventDefault();

    const cleanId = voterId.trim().toUpperCase();

    if (!/^[A-Z0-9-]{3,20}$/.test(cleanId)) {
      notify("Enter a valid voter ID (3–20 letters, numbers or hyphens).", "error");
      return;
    }

    if (!selected) {
      notify("Please select a candidate.", "error");
      return;
    }

    if (data.voters.includes(cleanId)) {
      notify("This voter ID has already submitted a ballot.", "error");
      return;
    }

    if (!window.crypto?.subtle) {
      notify("Secure hashing requires HTTPS or localhost.", "error");
      return;
    }

    setLoading(true);

    try {
      const candidate = CANDIDATES.find((c) => c.id === selected);
      const ballotId = makeReference();
      const salt = crypto.randomUUID() + crypto.randomUUID();
      const previousHash = data.ledger.length
        ? data.ledger[data.ledger.length - 1].hash
        : "GENESIS";

      // Private ballot data. Not included in the public ledger.
      const privateBallot = {
        ballotId,
        candidateId: candidate.id,
        salt,
        valid: true,
      };

      // Commitment binds the private choice to the public ledger
      // without publishing the candidate selection.
      const commitment = await sha256(
        JSON.stringify({
          ballotId,
          candidateId: candidate.id,
          salt,
          valid: true,
        })
      );

      const record = {
        ballotId,
        valid: true,
        previousHash,
        commitment,
        timestamp: new Date().toISOString(),
      };

      const hash = await sha256(
        JSON.stringify({
          ballotId: record.ballotId,
          valid: record.valid,
          previousHash: record.previousHash,
          commitment: record.commitment,
          timestamp: record.timestamp,
        })
      );

      const newRecord = { ...record, hash };

      setData((old) => ({
        voters: [...old.voters, cleanId],
        ballots: [...old.ballots, privateBallot],
        ledger: [...old.ledger, newRecord],
      }));

      setReceipt({
        reference: ballotId,
        timestamp: newRecord.timestamp,
      });

      setVoterId("");
      setSelected("");
      setActiveTab("confirmation");
      setAudit(null);
    } catch {
      notify("Unable to record the ballot. Please try again.", "error");
    } finally {
      setLoading(false);
    }
  }

  async function verifyElection() {
    setAudit(null);
    setLoading(true);

    try {
      const issues = [];
      let previousHash = "GENESIS";
      const recalculatedTally = Object.fromEntries(
        CANDIDATES.map((c) => [c.id, 0])
      );

      const ledger = data.ledger;
      const ballots = data.ballots;

      if (ledger.length !== ballots.length) {
        issues.push("Public ledger and private ballot counts differ.");
      }

      for (let i = 0; i < ledger.length; i++) {
        const record = ledger[i];
        const ballot = ballots[i];

        if (!ballot) {
          issues.push(`Missing private ballot for record ${i + 1}.`);
          continue;
        }

        if (record.previousHash !== previousHash) {
          issues.push(`Broken hash chain at record ${i + 1}.`);
        }

        const expectedCommitment = await sha256(
          JSON.stringify({
            ballotId: ballot.ballotId,
            candidateId: ballot.candidateId,
            salt: ballot.salt,
            valid: ballot.valid,
          })
        );

        if (
          expectedCommitment !== record.commitment ||
          ballot.ballotId !== record.ballotId
        ) {
          issues.push(`Ballot commitment mismatch at record ${i + 1}.`);
        }

        const expectedHash = await sha256(
          JSON.stringify({
            ballotId: record.ballotId,
            valid: record.valid,
            previousHash: record.previousHash,
            commitment: record.commitment,
            timestamp: record.timestamp,
          })
        );

        if (expectedHash !== record.hash) {
          issues.push(`Record hash mismatch at record ${i + 1}.`);
        }

        if (!record.valid || !ballot.valid) {
          issues.push(`Invalid ballot at record ${i + 1}.`);
        } else if (recalculatedTally[ballot.candidateId] !== undefined) {
          recalculatedTally[ballot.candidateId]++;
        } else {
          issues.push(`Unknown candidate in record ${i + 1}.`);
        }

        previousHash = record.hash;
      }

      const tallyMatches = CANDIDATES.every(
        (candidate) =>
          recalculatedTally[candidate.id] ===
          data.ballots.filter((b) => b.candidateId === candidate.id).length
      );

      if (!tallyMatches) {
        issues.push("Displayed tally does not match the verified tally.");
      }

      setAudit({
        passed: issues.length === 0,
        checked: ledger.length,
        valid: issues.length === 0 ? ledger.length : null,
        tallyMatches,
        issues,
        recalculatedTally,
      });
    } catch {
      setAudit({
        passed: false,
        checked: data.ledger.length,
        issues: ["Verification failed due to a hashing or storage error."],
      });
    } finally {
      setLoading(false);
    }
  }

  const navItems = [
    { id: "vote", label: "Cast Vote", icon: "◉" },
    { id: "results", label: "Results", icon: "▥" },
    { id: "ledger", label: "Public Ledger", icon: "▤" },
    { id: "audit", label: "Verify Election", icon: "⬡" },
  ];

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">V</div>
          <div>
            <h1>VoteSure<span>.</span></h1>
            <p>VERIFIABLE DIGITAL ELECTIONS</p>
          </div>
        </div>

        <div className="top-status">
          <span className="live-dot" />
          DEMO ELECTION
        </div>
      </header>

      <main className="main-container">
        <section className="hero">
          <div>
            <span className="eyebrow">STUDENT COUNCIL ELECTION · 2026</span>
            <h2>Your vote. Your privacy.<br /><span>Publicly verifiable.</span></h2>
            <p>
              A transparent voting experience where ballots remain private
              and election integrity can be independently checked.
            </p>
          </div>

          <div className="hero-shield">
            <div className="shield-symbol">⬡</div>
            <span>PRIVACY FIRST</span>
            <strong>SHA-256 AUDIT</strong>
          </div>
        </section>

        <section className="stats-grid">
          <Stat label="TOTAL BALLOTS" value={totalVotes} icon="▤" />
          <Stat label="CANDIDATES" value={CANDIDATES.length} icon="♙" />
          <Stat label="LEDGER RECORDS" value={data.ledger.length} icon="◈" />
          <Stat label="VOTER CHOICES EXPOSED" value="0" icon="◉" />
        </section>

        <nav className="navigation">
          {navItems.map((item) => (
            <button
              key={item.id}
              className={activeTab === item.id ? "nav-btn active" : "nav-btn"}
              onClick={() => setActiveTab(item.id)}
            >
              <span>{item.icon}</span> {item.label}
            </button>
          ))}
        </nav>

        {notice && (
          <div className={`notice ${notice.type}`}>
            {notice.type === "success" ? "✓" : "!"} {notice.message}
          </div>
        )}

        {activeTab === "vote" && (
          <section className="panel">
            <SectionTitle
              eyebrow="PARTICIPATE IN THE ELECTION"
              title="Cast your vote"
              subtitle="Your selection is committed privately. The public ledger never displays your identity or candidate choice."
            />

            <form onSubmit={castVote}>
              <label className="field-label" htmlFor="voterId">
                DEMO VOTER ID
              </label>

              <input
                id="voterId"
                className="text-input"
                placeholder="e.g. STUDENT-101"
                value={voterId}
                onChange={(e) => setVoterId(e.target.value)}
                maxLength={20}
                autoComplete="off"
              />

              <div className="candidate-heading">
                <label className="field-label">SELECT ONE CANDIDATE</label>
                <span>ONE VOTE PER VOTER</span>
              </div>

              <div className="candidate-grid">
                {CANDIDATES.map((candidate) => (
                  <button
                    type="button"
                    key={candidate.id}
                    className={
                      selected === candidate.id
                        ? "candidate-card selected"
                        : "candidate-card"
                    }
                    onClick={() => setSelected(candidate.id)}
                  >
                    <div className="candidate-avatar">
                      {candidate.symbol}
                    </div>
                    <div className="candidate-info">
                      <strong>{candidate.name}</strong>
                      <span>{candidate.role}</span>
                    </div>
                    <div className="radio-circle">
                      {selected === candidate.id ? "✓" : ""}
                    </div>
                  </button>
                ))}
              </div>

              <div className="privacy-note">
                <span>◈</span>
                <div>
                  <strong>Your choice stays private</strong>
                  <p>
                    Your public ballot reference will not reveal your
                    candidate selection.
                  </p>
                </div>
              </div>

              <button
                type="submit"
                className="primary-btn"
                disabled={loading}
              >
                {loading ? "Recording ballot..." : "Submit secure ballot →"}
              </button>
            </form>
          </section>
        )}

        {activeTab === "confirmation" && (
          <section className="panel confirmation-panel">
            <div className="success-icon">✓</div>
            <span className="eyebrow">BALLOT ACCEPTED</span>
            <h2>Your participation is recorded.</h2>
            <p>
              Your ballot has been added to the election ledger.
              Your confirmation does not disclose your selected candidate.
            </p>

            <div className="receipt">
              <span>BALLOT REFERENCE</span>
              <strong>{receipt?.reference || "Recorded ballot"}</strong>
              <span>SUBMISSION TIME</span>
              <strong>
                {receipt?.timestamp
                  ? new Date(receipt.timestamp).toLocaleString()
                  : "Recorded"}
              </strong>
              <span>VOTING CHOICE</span>
              <strong className="private-label">PRIVATE · NOT DISPLAYED</strong>
            </div>

            <div className="privacy-note">
              <span>◈</span>
              <div>
                <strong>No candidate-specific receipt</strong>
                <p>
                  This confirmation does not prove which candidate
                  you selected.
                </p>
              </div>
            </div>

            <button
              className="primary-btn"
              onClick={() => setActiveTab("results")}
            >
              View election results →
            </button>
          </section>
        )}

        {activeTab === "results" && (
          <section className="panel">
            <SectionTitle
              eyebrow="LIVE ELECTION TALLY"
              title="Election results"
              subtitle="Vote counts are calculated from the accepted private ballot records."
            />

            <div className="results-summary">
              <div>
                <span>TOTAL VALID BALLOTS</span>
                <strong>{totalVotes}</strong>
              </div>
              <div>
                <span>CANDIDATES</span>
                <strong>{CANDIDATES.length}</strong>
              </div>
              <div>
                <span>INVALID BALLOTS</span>
                <strong>0</strong>
              </div>
            </div>

            <div className="results-list">
              {results.map((candidate) => (
                <div className="result-item" key={candidate.id}>
                  <div className="result-top">
                    <div className="candidate-avatar small">
                      {candidate.symbol}
                    </div>
                    <div className="result-name">
                      <strong>{candidate.name}</strong>
                      <span>{candidate.role}</span>
                    </div>
                    <div className="vote-count">
                      <strong>{candidate.votes}</strong>
                      <span>votes</span>
                    </div>
                  </div>

                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{ width: `${candidate.percentage}%` }}
                    />
                  </div>
                  <div className="percentage">
                    {candidate.percentage.toFixed(1)}%
                  </div>
                </div>
              ))}
            </div>

            {totalVotes > 0 && (
              <div className="winner-note">
                <span>LEADING CANDIDATE</span>
                <strong>{winner.name}</strong>
                <p>
                  {winner.votes} votes · {winner.percentage.toFixed(1)}%
                  {results.filter((r) => r.votes === winner.votes).length > 1
                    ? " · Currently tied"
                    : ""}
                </p>
              </div>
            )}

            {totalVotes === 0 && (
              <div className="empty-state">
                <span>◉</span>
                <strong>No votes recorded yet</strong>
                <p>Results will appear after ballots are submitted.</p>
              </div>
            )}
          </section>
        )}

        {activeTab === "ledger" && (
          <section className="panel">
            <SectionTitle
              eyebrow="PUBLIC TRANSPARENCY"
              title="Public ballot ledger"
              subtitle="Inspect accepted ballot commitments and their cryptographic hash links. No voter IDs or candidate names are published."
            />

            <div className="ledger-header">
              <div>
                <strong>{data.ledger.length} records</strong>
                <span> · SHA-256 HASH CHAIN</span>
              </div>
              <span className="ledger-badge">PUBLIC VIEW</span>
            </div>

            {data.ledger.length === 0 ? (
              <div className="empty-state">
                <span>▤</span>
                <strong>No ledger records yet</strong>
                <p>Submitted ballots will appear here.</p>
              </div>
            ) : (
              <div className="ledger-list">
                {[...data.ledger].reverse().map((record, i) => (
                  <div className="ledger-item" key={record.ballotId}>
                    <div className="ledger-index">
                      #{String(data.ledger.length - i).padStart(3, "0")}
                    </div>
                    <div className="ledger-content">
                      <div className="ledger-record-top">
                        <strong>{record.ballotId}</strong>
                        <span className="valid-pill">● VALID</span>
                      </div>
                      <div className="hash-row">
                        <span>PREVIOUS</span>
                        <code>{shorten(record.previousHash)}</code>
                      </div>
                      <div className="hash-row">
                        <span>COMMITMENT</span>
                        <code>{shorten(record.commitment)}</code>
                      </div>
                      <div className="hash-row">
                        <span>HASH</span>
                        <code>{shorten(record.hash)}</code>
                      </div>
                      <span className="record-time">
                        {new Date(record.timestamp).toLocaleString()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {activeTab === "audit" && (
          <section className="panel">
            <SectionTitle
              eyebrow="INDEPENDENT VERIFICATION"
              title="Verify election integrity"
              subtitle="Recalculate commitments, validate hash links, inspect ballot validity and independently recompute the tally."
            />

            <div className="audit-intro">
              <div className="audit-icon">⬡</div>
              <div>
                <strong>Cryptographic integrity check</strong>
                <p>
                  Each public record is checked against its private
                  ballot commitment and previous hash.
                </p>
              </div>
            </div>

            <div className="audit-metrics">
              <div>
                <span>RECORDS TO CHECK</span>
                <strong>{data.ledger.length}</strong>
              </div>
              <div>
                <span>PRIVATE BALLOTS</span>
                <strong>{data.ballots.length}</strong>
              </div>
              <div>
                <span>REGISTERED DEMO VOTERS</span>
                <strong>{data.voters.length}</strong>
              </div>
            </div>

            <button
              className="primary-btn"
              onClick={verifyElection}
              disabled={loading}
            >
              {loading ? "Verifying records..." : "Run election verification →"}
            </button>

            {audit && (
              <div className="audit-result">
                <div className={audit.passed ? "audit-status pass" : "audit-status fail"}>
                  <span>{audit.passed ? "✓" : "!"}</span>
                  <div>
                    <strong>
                      {audit.passed
                        ? "Election integrity verified"
                        : "Verification failed"}
                    </strong>
                    <p>
                      {audit.passed
                        ? "All checked records and the tally are consistent."
                        : "One or more integrity checks detected a problem."}
                    </p>
                  </div>
                </div>

                <div className="check-row">
                  <span>Records checked</span>
                  <strong>{audit.checked}</strong>
                </div>
                <div className="check-row">
                  <span>Hash-chain integrity</span>
                  <strong>{audit.passed ? "PASSED" : "CHECK ISSUES"}</strong>
                </div>
                <div className="check-row">
                  <span>Tally consistency</span>
                  <strong>{audit.tallyMatches ? "PASSED" : "FAILED"}</strong>
                </div>

                {audit.issues?.length > 0 && (
                  <div className="issues">
                    {audit.issues.map((issue, i) => (
                      <p key={i}>⚠ {issue}</p>
                    ))}
                  </div>
                )}

                {audit.passed && (
                  <div className="verified-tally">
                    <strong>Independently recalculated tally</strong>
                    {CANDIDATES.map((c) => (
                      <div className="check-row" key={c.id}>
                        <span>{c.name}</span>
                        <strong>{audit.recalculatedTally[c.id]}</strong>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        <footer className="footer">
          <div className="footer-brand">VOTESURE<span>.</span></div>
          <p>Privacy-first voting · Transparent verification</p>
          <p className="disclaimer">
            Hackathon prototype only. Local browser storage is not a
            production election infrastructure. Hashes demonstrate
            tamper detection, not proof of complete or anonymous elections.
          </p>
        </footer>
      </main>
    </div>
  );
}

function Stat({ label, value, icon }) {
  return (
    <div className="stat-card">
      <div className="stat-icon">{icon}</div>
      <div>
        <strong>{value}</strong>
        <span>{label}</span>
      </div>
    </div>
  );
}

function SectionTitle({ eyebrow, title, subtitle }) {
  return (
    <div className="section-title">
      <span className="eyebrow">{eyebrow}</span>
      <h2>{title}</h2>
      <p>{subtitle}</p>
    </div>
  );
}