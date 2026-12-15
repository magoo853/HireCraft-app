import { StructuredResume, emptyResume } from "./types";
import { MONTHS, DATE_RANGE_RE, DATE_OPEN_RE } from "./date-res";
import { findPhone } from "./contact";

/* Client-side resume structuring: extracted text -> structured resume.
 * File ingestion (PDF / DOCX / TXT -> text) lives in ./parse-file so tabs
 * that only structure or score text don't pay for it in First Load JS. */

const SECTION_HEADERS: [RegExp, keyof Pick<StructuredResume, "summary" | "experience" | "education" | "skills"> | "projects" | "summaryExperience" | "certifications" | "awards" | "other"][] = [
  // Combined headers ("PROFESSIONAL EXPERIENCE & ABILITY SUMMARY") start as a
  // summary and flip to experience at the first dated job line.
  [/experience.*summary|summary.*experience/i, "summaryExperience"],
  [/^(professional\s+)?summary$/i, "summary"],
  [/^objective$/i, "summary"],
  [/^career\s+objective$/i, "summary"],
  [/^profile$/i, "summary"],
  [/^professional\s+profile$/i, "summary"],
  [/^career\s+summary$/i, "summary"],
  [/^ability\s+summary$/i, "summary"],
  [/^summary\s+of\s+(qualifications|experience)$/i, "summary"],
  [/^(work\s+)?experience$/i, "experience"],
  [/^employment(\s+history)?$/i, "experience"],
  [/^professional\s+experience$/i, "experience"],
  [/^work\s+history$/i, "experience"],
  [/^professional\s+accomplishments\s*(and|&)\s*experience$/i, "experience"],
  [/^career\s+history$/i, "experience"],
  [/^professional\s+background$/i, "experience"],
  // All-caps "… LEADERSHIP" sections ("MUNICIPAL & GOVERNMENT
  // LEADERSHIP") hold prose plus dated roles — the combined handler
  // keeps prose as summary and flips to experience at the first dated
  // job line. Caps-only on purpose: a Title Case "Team Leadership"
  // line is a skill, not a section, and must not flip anything.
  [/^[A-Z][A-Z\s&,.'-]{0,60}LEADERSHIP$/, "summaryExperience"],
  // "Career Highlights" bullets are achievements: the combined handler
  // keeps the prose as summary and flips to experience at the first
  // dated job line, instead of letting the header and its bullets glue
  // onto whatever section came before (usually the profile summary).
  [/^career\s+highlights$/i, "summaryExperience"],
  // Generic titled experience header: 1–4 capitalized words (plus
  // connectors) ending in Experience/Employment — "Leadership Experience",
  // "Professional Accomplishments and Experience". The leading token must
  // be a capitalized word, so a skills cell like "10+ Years of Leadership
  // Experience" (starts with a digit) can never trip it.
  [/^(?:(?:[A-Z][a-z]+|of|and|the|&)\s+){0,3}(?:Experience|Employment)$/, "experience"],
  [/^military\s+(experience|service)$/i, "experience"],
  [/^education$/i, "education"],
  [/^(technical\s+)?skills$/i, "skills"],
  [/^clinical\s+skills$/i, "skills"],
  [/^areas?\s+of\s+expertise$/i, "skills"],
  // Generic "… Skills" headers ("Computer Skills", "Language Skills").
  // Capitalization-constrained on purpose: a lowercase prose line that
  // merely ends in the word "skills" must never flip the section.
  [/^([A-Z][a-z]+\s+){0,3}Skills$/, "skills"],
  [/^([A-Z]+\s+){0,3}SKILLS$/, "skills"],
  [/^core\s+competencies$/i, "skills"],
  [/^core\s+qualifications$/i, "skills"],
  [/^qualifications$/i, "skills"],
  [/^projects?$/i, "projects"],
  // Certifications / training / awards have real homes now — they render in
  // every design template and the text export.
  [/^professional\s+military\s+education$/i, "certifications"],
  [/^(professional\s+)?certifications/i, "certifications"],
  [/^licenses?\s*(&|and)?\s*certifications/i, "certifications"],
  [/^licen[cs]es?\s*(&|and)\s*endorsements?$/i, "certifications"],
  [/^licen[cs]es?$/i, "certifications"],
  [/^endorsements?$/i, "certifications"],
  [/^training\s*(&|and)\s*certifications/i, "certifications"],
  // All-caps training sections ("MUNICIPAL TRAINING & STATEWIDE
  // SERVICE") list training and service credentials. The caps + length
  // shape keeps ordinary prose lines that mention training from
  // flipping the section mid-resume.
  [/(?=[A-Z0-9\s&,.'-]{4,55}$)(?=.*TRAINING)/, "certifications"],
  // Title Case training headers ("Training", "Professional Training",
  // "Training & Development") — the caps lookahead above only catches
  // the all-caps shape. Whole-line matches only, like every header, so
  // a bullet that mentions training can't trip them.
  [/^training$/i, "certifications"],
  [/^professional\s+training$/i, "certifications"],
  [/^training\s*(&|and)\s*development$/i, "certifications"],
  [/^awards/i, "awards"],
  [/^honors?\s*(&|and)\s*awards/i, "awards"],
  [/^decorations/i, "awards"],
  [/^affiliations$/i, "certifications"],
  [/^security\s+clearance/i, "certifications"],
];

/** The datelike tail a job-header line carries: a full range, else an open-ended start. */
function matchJobDates(line: string): string {
  return line.match(DATE_RANGE_RE)?.[0] ?? line.match(DATE_OPEN_RE)?.[0] ?? "";
}
function hasJobDates(line: string): boolean {
  return DATE_RANGE_RE.test(line) || DATE_OPEN_RE.test(line);
}
/** Federal grade/series codes ("GS-0346-12", "GS-12"): metadata that
 * rides along on job headers — never an employer, never a job itself. */
const CODE_LINE_RE = /^[A-Z]{1,5}-\d{2,4}(-\d{1,2})?$/;
function isCodeLine(line: string): boolean {
  return line.length <= 20 && CODE_LINE_RE.test(line);
}
/** Drop grade/code segments from a comma-split header line. */
function stripCodeSegments(line: string): string {
  const segs = line.split(/,\s*/);
  if (segs.length < 2) return line;
  const kept = segs.filter((s) => !CODE_LINE_RE.test(s.trim()));
  return kept.length ? kept.join(", ") : line;
}
/** A line that is ONLY a date range / open-ended start ("10/2018 – Present"). */
function isDatesOnlyLine(line: string): boolean {
  if (!hasJobDates(line)) return false;
  return line.replace(DATE_RANGE_RE, "").replace(DATE_OPEN_RE, "").replace(/[\s;:,|()—–-]+/g, "") === "";
}
/** Header-shaped but unknown: short, ALL-CAPS, no sentence punctuation. */
function isUnknownCapsHeader(line: string): boolean {
  const words = line.split(/\s+/);
  return (
    line.length >= 4 &&
    line.length <= 60 &&
    words.length >= 2 &&
    words.length <= 6 &&
    /^[A-Z0-9][A-Z0-9 &,'’.\/-]*$/.test(line) &&
    /[A-Z]{2,}/.test(line)
  );
}
const ACTION_VERBS = /^(administered|managed|led|developed|provided|directed|supervised|responsible|oversaw|maintained|coordinated|performed|conducted|executed|delivered|supported|assisted|ensured|prepared|operated|served|worked|handled|processed|created|built|implemented|trained|evaluated|reviewed|planned|organized|monitored|advised|negotiated|achieved|improved|increased|reduced|streamlined|established|designed|launched|mentored|briefed)\b/i;

/** "Title, Company, Location; Feb 2015 – Present, Rank, …" → parts. */
function parseJobHeader(line: string): { title: string; company: string; dates: string } {
  const dates = matchJobDates(line);
  let head = line.split(";")[0];
  head = head.replace(DATE_RANGE_RE, "").replace(DATE_OPEN_RE, "").replace(/[:;,|]\s*$/, "").trim();
  let segs = head.split(/,\s*/).filter(Boolean);
  if (segs.length === 1 && /[|—–]/.test(head)) segs = head.split(/\s*[|—–]\s*/).filter(Boolean);
  // A grade/series code in the second slot ("Title, GS-0346-12, Agency"
  // or a bare "Title, GS-0346-12") is metadata, not the employer.
  if (segs.length > 1 && CODE_LINE_RE.test(segs[1])) segs.splice(1, 1);
  return {
    title: segs[0] ?? head,
    company: segs.slice(1, 3).join(", ").replace(/\s*\|\s*$/, "").trim(),
    dates,
  };
}

/** Heuristic: split flat resume text into a StructuredResume. */
/** Lines that are PDF/browser furniture, not content (print headers, footers, page numbers). */
export function isPdfJunkLine(line: string): boolean {
  const l = line.trim();
  return (
    /^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(l) || // "10/12/26, 12:08 PM (1) James Hicks | LinkedIn"
    /\|\s*LinkedIn\s*$/i.test(l) ||
    /^page \d+(\s+of\s+\d+)?$/i.test(l) ||
    /^https?:\/\/\S+\s*\d+\/\d+\s*$/.test(l) || // "https://www.linkedin.com/in/…  3/11"
    /^https?:\/\/\S+$/.test(l) || // a bare URL on its own line
    /^\d+\/\d+$/.test(l) || // bare "3/11" page marker
    /^…?\s*more\s*…?$/i.test(l)
  );
}

/** Skill phrases scanned for when a resume has no skills section. */
const SKILL_TERMS = [
  "strategic sourcing", "contract management", "federal contracting", "government contracting",
  "spend analysis", "market research", "source selection", "negotiation", "vendor management",
  "supplier management", "procurement", "subcontracting", "purchasing", "acquisitions",
  "FAR", "DFARS", "budget management", "budgeting", "risk management", "compliance",
  "team leadership", "leadership", "supervision", "project management", "program management",
  "operations management", "logistics", "supply chain", "inventory management", "data analysis",
  "Microsoft Excel", "Microsoft Office", "PowerPoint", "public speaking", "training",
  "quality assurance", "process improvement", "stakeholder engagement", "scheduling",
  "customer service", "sales", "marketing", "accounting", "financial analysis", "auditing",
  "investigations", "physical security", "emergency management", "cybersecurity",
  "network administration", "help desk", "JavaScript", "Python", "SQL", "Java", "React",
  "cloud computing", "AWS", "Azure", "bookkeeping", "payroll", "recruiting", "onboarding",
  "case management", "grant writing", "technical writing", "documentation", "mentoring",
  "cross-functional collaboration", "performance management", "policy development",
];

/** Skills literally present in the text, in order of first appearance. */
export function deriveSkills(text: string): string[] {
  const lower = text.toLowerCase();
  const found: { term: string; at: number }[] = [];
  for (const term of SKILL_TERMS) {
    const at = lower.indexOf(term.toLowerCase());
    if (at !== -1) found.push({ term, at });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.term).slice(0, 14);
}

export function textToStructured(text: string): StructuredResume {
  // LinkedIn profile PDFs (official export or browser print) need their own parser.
  if (looksLikeLinkedInProfile(text)) return parseLinkedInProfile(text);
  const r = emptyResume();
  r.rawText = text;
  // Normalize lines: strip invisible characters Word/PDF exports embed
  // (soft hyphens broke date ranges like "Aug 2021 ­– Present") and
  // collapse tab / multi-space runs (table cells, date columns) that
  // otherwise survive into parsed fields.
  const lines = text
    .split("\n")
    .map((l) => l.replace(/[\u00AD\u200B-\u200D\uFEFF]/g, "").replace(/[\t ]+/g, " ").trim())
    .filter((l) => !isPdfJunkLine(l));

  // Contact block: first ~6 lines
  const head = lines.slice(0, 8).join("\n");
  r.email = head.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] ?? "";
  // PDF extraction often spaces the separators ("706 - 436 - 9695") and
  // exports swap in Unicode dashes; findPhone (lib/contact.ts) normalizes
  // both. Store the compact form.
  r.phone = findPhone(head).replace(/\s*([-.])\s*/g, "$1");
  r.linkedin = head.match(/(linkedin\.com\/[^\s)]+)/i)?.[0] ?? "";
  const locMatch = head.match(/\b([A-Z][a-z]+(?:[^\S\n]+[A-Z][a-z]+)?),[^\S\n]*([A-Z]{2})\b/);
  r.location = locMatch ? locMatch[0] : "";
  const nameLine = lines.find((l) => l.length > 2 && l.length < 60 && !/[@\d]/.test(l) && !/summary|resume|curriculum/i.test(l));
  r.name = nameLine ?? "";

  // Section split
  const sections = new Map<string, string[]>();
  let current: string | null = null;
  for (const line of lines) {
    const headerLine = line.trim().replace(/:\s*$/, "");
    const header = SECTION_HEADERS.find(([re]) => re.test(headerLine));
    if (header) {
      current = header[1];
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    // Unknown-header guard: a short ALL-CAPS line inside a prose
    // summary is a section header we don't know. Rather than gluing the
    // whole following block into the summary, park it in the catch-all
    // bucket until the next known header arrives.
    if (current === "summary" && isUnknownCapsHeader(line)) {
      current = "other";
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    // Combined summary+experience header: summary prose runs until the
    // first line carrying a job date range, then it's experience.
    if (current === "summaryExperience" && DATE_RANGE_RE.test(line)) {
      current = "experience";
      if (!sections.has(current)) sections.set(current, []);
    }
    if (current === "summaryExperience") {
      if (!sections.has("summary")) sections.set("summary", []);
      sections.get("summary")!.push(line);
    } else if (current) {
      sections.get(current)!.push(line);
    }
  }

  r.summary = (sections.get("summary") ?? []).filter((l) => l.length > 10).join(" ");

  const expLines = sections.get("experience") ?? [];
  let currentJob: StructuredResume["experience"][number] | null = null;
  for (let idx = 0; idx < expLines.length; idx++) {
    const line = expLines[idx];
    if (/^[•\-\*▪◦‣·]/.test(line) || /^\d+[.)]\s/.test(line)) {
      const bullet = line.replace(/^[•\-\*▪◦‣·]\s*/, "").replace(/^\d+[.)]\s*/, "").trim();
      if (currentJob) currentJob.bullets.push(bullet);
      else {
        currentJob = { title: "", company: "", dates: "", bullets: [bullet] };
        r.experience.push(currentJob);
      }
    } else if (line.length > 3) {
      const hasDate = hasJobDates(line);
      // A long sentence opening with an action verb is a bullet that lost
      // its marker, not a job title — don't promote it to a role.
      const sentenceLike = line.split(/\s+/).length > 6 && ACTION_VERBS.test(line);
      // A line opening lowercase is a wrapped bullet continuation, never
      // a job header — real headers open with a capital or a digit (or
      // carry the job's dates). Without this, every wrapped line of a
      // long bullet could mint a phantom job ("shipping/receiving").
      const startsLower = /^[a-z]/.test(line);
      const looksLikeHeader = hasDate || (line.length < 90 && !sentenceLike && !startsLower);
      if (looksLikeHeader) {
        // Table-layout split: in table extractions a job's company can
        // land on its own row right after the dated title row. A dateless
        // header-looking line that arrives while the current role is a
        // just-created dated role with no company and no bullets yet is
        // that role's company row — not a new role. A role that already
        // has a company (or any bullets) never absorbs the line: it may
        // be a genuine next header.
        if (
          !hasDate &&
          currentJob &&
          currentJob.dates &&
          !currentJob.company &&
          currentJob.bullets.length === 0
        ) {
          currentJob.company = line.replace(/\s*\|\s*$/, "").trim();
          continue;
        }
        // Two-line job header: the title stands alone (blank lines may
        // intervene) and a following line carries "Company, Location;
        // dates". Merge them into one role instead of a title-only role
        // plus a company-only role.
        if (!hasDate) {
          let j = idx + 1;
          while (j < expLines.length && !expLines[j]) j++;
          const next = expLines[j];
          if (next && hasJobDates(next) && !/^[•\-\*▪◦‣·]/.test(next)) {
            const nd = matchJobDates(next);
            const nHead = next.split(";")[0].replace(DATE_RANGE_RE, "").replace(DATE_OPEN_RE, "").replace(/[:;,|]\s*$/, "").trim();
            currentJob = { title: stripCodeSegments(line), company: nHead, dates: nd, bullets: [] };
            r.experience.push(currentJob);
            idx = j; // the company/dates line is consumed
            continue;
          }
          // Three-line job header: title / company / dates on separate
          // lines ("Westlake High School, Atlanta, GA" over "Aug 2018 –
          // Present"). Federal resumes add a grade line ("GS-0346-12")
          // standing alone between company and dates — absorb it; it
          // is not the employer and not a job of its own.
          const peekIdx = (from: number): number => {
            let k = from;
            while (k < expLines.length && !expLines[k]) k++;
            return k;
          };
          const isBulletLine = (s: string) => /^[•\-\*▪◦‣·]/.test(s);
          const headerish = (s: string) =>
            s.length < 100 && !/^[a-z]/.test(s) && !(s.split(/\s+/).length > 6 && ACTION_VERBS.test(s));
          const cleanCompany = (s: string) => s.replace(/\s*\|\s*$/, "").trim();
          const j1 = peekIdx(idx + 1);
          const l1 = expLines[j1];
          if (l1 && !isBulletLine(l1) && !hasJobDates(l1)) {
            if (isCodeLine(l1)) {
              // title / grade / company+dates — the whole head of the
              // dated line is the employer (as in the two-line merge).
              const j2 = peekIdx(j1 + 1);
              const l2 = expLines[j2];
              if (l2 && !isBulletLine(l2) && hasJobDates(l2)) {
                const head2 = l2.split(";")[0].replace(DATE_RANGE_RE, "").replace(DATE_OPEN_RE, "").replace(/[:;,|]\s*$/, "").trim();
                currentJob = { title: stripCodeSegments(line), company: head2, dates: matchJobDates(l2), bullets: [] };
                r.experience.push(currentJob);
                idx = j2;
                continue;
              }
            } else if (headerish(l1)) {
              const j2 = peekIdx(j1 + 1);
              const l2 = expLines[j2];
              // title / company / dates-only
              if (l2 && isDatesOnlyLine(l2)) {
                currentJob = { title: stripCodeSegments(line), company: cleanCompany(l1), dates: matchJobDates(l2), bullets: [] };
                r.experience.push(currentJob);
                idx = j2;
                continue;
              }
              // title / company / grade / dates-only
              if (l2 && isCodeLine(l2)) {
                const j3 = peekIdx(j2 + 1);
                const l3 = expLines[j3];
                if (l3 && isDatesOnlyLine(l3)) {
                  currentJob = { title: stripCodeSegments(line), company: cleanCompany(l1), dates: matchJobDates(l3), bullets: [] };
                  r.experience.push(currentJob);
                  idx = j3;
                  continue;
                }
              }
            }
          }
        }
        currentJob = { ...parseJobHeader(line), bullets: [] };
        r.experience.push(currentJob);
      } else if (currentJob) {
        // Wrapped-bullet continuation: rejoin the previous bullet
        // instead of minting a fragment bullet of its own.
        if (startsLower && currentJob.bullets.length) {
          const last = currentJob.bullets.length - 1;
          currentJob.bullets[last] = `${currentJob.bullets[last]} ${line}`;
        } else {
          currentJob.bullets.push(line);
        }
      }
    }
  }

  // Education: one entry per degree line ("M.B.A, …, University of X, Dec 2017").
  const eduLines = (sections.get("education") ?? []).filter((l) => l.length > 3);
  const DEGREE_RE = /\b(bachelor|master|associate|doctor|ph\.?\s?d|m\.?\s?b\.?\s?a|b\.?\s?s|b\.?\s?a|a\.?\s?a\.?\s?s|a\.?\s?a|m\.?\s?s|m\.?\s?a|m\.?\s?ed|diploma|certificate|ged)\b/i;
  for (const line of eduLines) {
    if (DEGREE_RE.test(line)) {
      const segs = line.split(/,\s*/).filter(Boolean);
      const dates = line.match(new RegExp(`(?:${MONTHS})\\.?\\s+\\d{4}|\\b(19|20)\\d{2}\\b`, "i"))?.[0] ?? "";
      const schoolCandidates = segs.filter((s) => /university|college|academy|institute|school|seminary/i.test(s));
      const school = schoolCandidates.find((s) => !DEGREE_RE.test(s)) ?? schoolCandidates[0] ?? "";
      // Degree is what precedes the school on the line ("Master of X,
      // University of Y, City, ST  Dec 2017"). School-first lines fall
      // back to everything-but-the-school, minus the date segment and a
      // trailing bare state — the city/state and the date are not part
      // of the degree name.
      const schoolIdx = segs.indexOf(school);
      let degreeSegs = schoolIdx > 0 ? segs.slice(0, schoolIdx) : segs.filter((s) => s !== school);
      degreeSegs = degreeSegs.filter((s) => !(dates && s.includes(dates)));
      while (degreeSegs.length && /^[A-Z]{2}$/.test(degreeSegs[degreeSegs.length - 1])) degreeSegs.pop();
      const degree = degreeSegs.join(", ");
      r.education.push({ school, degree, dates, details: "" });
    } else if (r.education.length) {
      const last = r.education[r.education.length - 1];
      last.details = last.details ? `${last.details} ${line}` : line;
    }
  }

  // Skills lines often carry a colon category label ("Languages:
  // TypeScript, Go"). The label is organizational, not a skill: strip
  // it and parse the rest as items. Two exceptions: a multi-word label
  // in a functional resume IS the competency ("Project Coordination:
  // multi-team scheduling, …"), so it stays as an item of its own; and
  // a line that is ONLY a label ("Project Coordination:") is the group
  // header for the items after it — it survives below as a token with
  // its trailing colon trimmed, and the following lines parse normally.
  const SKILL_LABEL_DROP = new Set([
    "languages", "tools", "technologies", "software", "platforms", "databases",
    "frameworks", "frontend", "front-end", "backend", "back-end", "devops",
    "systems", "applications", "other", "miscellaneous",
  ]);
  const skillTokens: string[] = [];
  for (const line of sections.get("skills") ?? []) {
    const labelMatch = line.match(/^([A-Za-z][A-Za-z0-9 &/'-]{0,30}):\s+(\S.*)$/);
    const labelWords = labelMatch ? labelMatch[1].trim().split(/\s+/) : [];
    if (labelMatch && labelWords.length <= 3) {
      const label = labelMatch[1].trim();
      if (labelWords.length >= 2 && !SKILL_LABEL_DROP.has(label.toLowerCase())) skillTokens.push(label);
      for (const part of labelMatch[2].split(/[,;•|]/)) skillTokens.push(part);
    } else {
      for (const part of line.split(/[,;•|]/)) skillTokens.push(part);
    }
  }
  r.skills = skillTokens
    .map((s) => s.trim().replace(/:\s*$/, ""))
    // The length cap keeps sentence fragments out of skills; 45 (was
    // 40) so a long two-noun skill at exactly 40 chars ("IV Therapy
    // and Medication Administration") is not dropped on the boundary.
    .filter((s) => s.length > 1 && s.length < 45)
    .slice(0, 30);
  // A thin skills section still outranks derivation: keep the user's own
  // listed skills first and only top up with derived terms that aren't
  // already covered. With no section at all, derivation stands alone.
  if (r.skills.length < 4) {
    const derived = deriveSkills(r.rawText).filter(
      (d) => !r.skills.some((s) => s.toLowerCase().includes(d.toLowerCase()) || d.toLowerCase().includes(s.toLowerCase()))
    );
    r.skills = [...r.skills, ...derived].slice(0, 14);
  }

  const projLines = sections.get("projects") ?? [];
  let currentProj: StructuredResume["projects"][number] | null = null;
  for (const line of projLines) {
    if (/^[•\-\*▪◦‣·]/.test(line)) {
      const bullet = line.replace(/^[•\-\*▪◦‣·]\s*/, "").trim();
      if (currentProj) currentProj.bullets.push(bullet);
    } else if (line.length > 3) {
      // A long sentence-like line directly under a project name, before
      // any bullets, is that project's description — not a second
      // project ("Open Ledger CLI" / "Open-source command-line tool…").
      if (
        currentProj &&
        !currentProj.description &&
        currentProj.bullets.length === 0 &&
        (line.length > 50 || line.split(/\s+/).length > 8)
      ) {
        currentProj.description = line;
      } else {
        currentProj = { name: line, description: "", tech: "", bullets: [] };
        r.projects.push(currentProj);
      }
    }
  }

  const listSection = (key: string) =>
    (sections.get(key) ?? [])
      .map((l) => l.replace(/^[•\-\*▪◦‣·]\s*/, "").trim())
      .filter((l) => l.length > 3);
  r.certifications = Array.from(new Set(listSection("certifications"))).slice(0, 20);
  r.awards = Array.from(new Set(listSection("awards"))).slice(0, 20);

  return r;
}

/** Serialize a structured resume back to clean plain text (for ATS view / export). */
export function structuredToText(r: StructuredResume): string {
  const out: string[] = [];
  if (r.name) out.push(r.name);
  const contact = [r.location, r.phone, r.email, r.linkedin].filter(Boolean).join(" | ");
  if (contact) out.push(contact);
  out.push("");
  if (r.summary) out.push("SUMMARY", r.summary, "");
  if (r.experience.length) {
    out.push("EXPERIENCE");
    for (const e of r.experience) {
      out.push(`${e.title}${e.company ? `, ${e.company}` : ""}${e.dates ? ` — ${e.dates}` : ""}`);
      for (const b of e.bullets) out.push(`• ${b}`);
      out.push("");
    }
  }
  if (r.projects.length) {
    out.push("PROJECTS");
    for (const p of r.projects) {
      out.push(`${p.name}${p.tech ? ` (${p.tech})` : ""}`);
      if (p.description) out.push(p.description);
      for (const b of p.bullets) out.push(`• ${b}`);
      out.push("");
    }
  }
  if (r.education.length) {
    out.push("EDUCATION");
    for (const e of r.education) out.push(`${e.degree} — ${e.school}${e.dates ? `, ${e.dates}` : ""}${e.details ? `\n${e.details}` : ""}`);
    out.push("");
  }
  if (r.skills.length) out.push("SKILLS", r.skills.join(", "), "");
  if (r.certifications?.length) out.push("CERTIFICATIONS & TRAINING", ...r.certifications.map((c) => `• ${c}`), "");
  if (r.awards?.length) out.push("AWARDS & HONORS", ...r.awards.map((a) => `• ${a}`), "");
  return out.join("\n");
}

/* ------------------------------------------------------------------ */
/* LinkedIn profile parsing                                            */
/* ------------------------------------------------------------------ */

const LI_MONTHS = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";

/** Heuristic: is this text a LinkedIn profile (vs. a resume document)? */
export function looksLikeLinkedInProfile(text: string): boolean {
  const head = text.slice(0, 600);
  if (/\|\s*LinkedIn/.test(head)) return true;
  return /linkedin\.com\/in\//i.test(text) && /\bTop skills\b/i.test(text) && /\bExperience\b/.test(text);
}
const LI_DATE_RE = new RegExp(`^(?:${LI_MONTHS})\\s\\d{4}\\s*[-–—]\\s*(?:Present|(?:${LI_MONTHS})\\s\\d{4})`);
const LI_COMPANY_CTX_RE = /^(Full-time|Part-time|Contract|Internship|Freelance|Self-employed)\s*·\s*(\d+\s*yrs?|\d+\s*mos)/;
const LI_TOTAL_DUR_RE = /^\d+\s*yrs?\s*\d*\s*mos$/;
const LI_SKILLS_TAIL_RE = /\s+and\s+\+\d+\s+skills?\.?$/i;
const LI_HEADINGS = new Set([
  "about", "experience", "education", "licenses & certifications", "licenses", "skills",
  "top skills", "featured", "activity", "projects", "honors & awards", "courses",
  "volunteer experience", "recommendations", "interests", "languages", "publications",
]);

function liClean(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0 && !isPdfJunkLine(l));
}

function liSection(lines: string[], heading: string, endHeadings: string[]): string[] {
  const start = lines.findIndex((l) => l.toLowerCase() === heading);
  if (start === -1) return [];
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (endHeadings.includes(lines[i].toLowerCase())) break;
    out.push(lines[i]);
  }
  return out;
}

function liDescriptionToBullets(descLines: string[]): string[] {
  const joined = descLines
    .join(" ")
    .replace(/…\s*more\s*…?/gi, "")
    .replace(/\s*…\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!joined) return [];
  const sentences = joined.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length >= 25);
  if (sentences.length) return sentences.slice(0, 6);
  return joined.length >= 25 ? [joined] : [];
}

/**
 * Parse a LinkedIn profile (official PDF export or browser print) into a
 * structured resume. The generic section parser mangles LinkedIn's layout,
 * so this anchors on the date-range line that starts every role block.
 */
export function parseLinkedInProfile(text: string): StructuredResume {
  const r = emptyResume();
  r.rawText = text;
  const lines = liClean(text);

  // Name: first short line before the About/Experience headings.
  const firstHeading = lines.findIndex((l) => LI_HEADINGS.has(l.toLowerCase()));
  const head = lines.slice(0, firstHeading === -1 ? 6 : firstHeading);
  r.name = head.find((l) => l.length > 2 && l.length < 50 && !/[@|·\d]/.test(l) && !/followers|connections/i.test(l)) ?? "";
  r.email = text.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] ?? "";
  r.linkedin = text.match(/(linkedin\.com\/[^\s)]+)/i)?.[0] ?? "";
  const locMatch = text.match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?,\s*[A-Z][a-z]+(?:,\s*United States)?)\b/);
  r.location = locMatch ? locMatch[0] : "";

  // About -> summary
  const about = liSection(lines, "about", ["top skills", "featured", "activity", "experience", "education"]);
  r.summary = about.join(" ").replace(/…\s*more\s*…?/gi, "").trim().slice(0, 1200);

  // Top skills (bulleted with • in exports, · in prints). Join the block's
  // lines first — skill names wrap across lines ("Executive Protection &" /
  // "Investigations" is one skill).
  const skills = new Set<string>();
  const topIdx = lines.findIndex((l) => l.toLowerCase() === "top skills");
  if (topIdx !== -1) {
    const block: string[] = [];
    for (let i = topIdx + 1; i < Math.min(lines.length, topIdx + 4); i++) {
      if (LI_HEADINGS.has(lines[i].toLowerCase())) break;
      block.push(lines[i]);
    }
    for (const part of block.join(" ").split(/[•·]/)) {
      const s = part.trim();
      if (s && s.length < 60) skills.add(s);
    }
  }

  // Experience — date-anchored blocks
  const expLines = liSection(lines, "experience", ["education", "licenses & certifications", "skills", "projects", "honors & awards", "volunteer experience", "courses"]);
  let currentCompany = "";
  let i = 0;
  while (i < expLines.length) {
    const line = expLines[i];
    // Company context header: "USAA" followed by "Full-time · 5 yrs 1 mo"
    if (i + 1 < expLines.length && (LI_COMPANY_CTX_RE.test(expLines[i + 1]) || LI_TOTAL_DUR_RE.test(expLines[i + 1]))) {
      currentCompany = line;
      i += 2;
      continue;
    }
    if (LI_DATE_RE.test(line)) {
      // Title/company sit above the date line.
      let title = "";
      let company = currentCompany;
      const above1 = expLines[i - 1] ?? "";
      const above2 = expLines[i - 2] ?? "";
      if (above1.includes("·") && !LI_DATE_RE.test(above1)) {
        company = above1.split("·")[0].trim();
        title = above2;
        // Wrapped title continuation ("…Investigative Services" / "(CSIS)")
        const above3 = expLines[i - 3] ?? "";
        if (title.startsWith("(") && above3 && !LI_DATE_RE.test(above3) && !LI_HEADINGS.has(above3.toLowerCase())) {
          title = `${above3} ${title}`;
        }
      } else {
        title = above1;
      }
      // Collect description lines until the next block starts.
      const desc: string[] = [];
      let j = i + 1;
      while (j < expLines.length) {
        const l = expLines[j];
        if (LI_DATE_RE.test(l)) break;
        if (j + 1 < expLines.length && (LI_COMPANY_CTX_RE.test(expLines[j + 1]) || LI_TOTAL_DUR_RE.test(expLines[j + 1]))) break;
        // Next role's title (its company line or date line follows)
        if (j + 1 < expLines.length && LI_DATE_RE.test(expLines[j + 1])) break;
        if (j + 2 < expLines.length && LI_DATE_RE.test(expLines[j + 2]) && expLines[j + 1].includes("·")) break;
        if (LI_SKILLS_TAIL_RE.test(l) || /\+\d+\s+skills?\.?$/i.test(l)) {
          for (const part of l.replace(LI_SKILLS_TAIL_RE, "").split(/,|\s+and\s+/)) {
            const s = part.trim();
            if (s && s.length < 60) skills.add(s);
          }
          j++;
          continue;
        }
        // Location line right after the dates
        if (desc.length === 0 && (/·\s*(On-site|Remote|Hybrid)/.test(l) || l === "United States" || l === "Remote" || /^[A-Z][\w .]+,\s*[A-Z]{2}/.test(l) || /,\s*United States$/.test(l))) {
          j++;
          continue;
        }
        desc.push(l);
        j++;
      }
      if (title && !LI_HEADINGS.has(title.toLowerCase())) {
        r.experience.push({ title, company, dates: line, bullets: liDescriptionToBullets(desc) });
      }
      i = j;
      continue;
    }
    i++;
  }

  // Education — first school/degree pair
  const eduLines = liSection(lines, "education", ["licenses & certifications", "skills", "experience", "courses", "honors & awards"]);
  if (eduLines.length >= 2) {
    r.education.push({ school: eduLines[0], degree: eduLines[1], dates: eduLines.slice(2).join(" ").match(/((19|20)\d{2})/g)?.join(" – ") ?? "", details: "" });
  } else if (eduLines.length === 1) {
    r.education.push({ school: eduLines[0], degree: "", dates: "", details: "" });
  }

  r.certifications = liSection(lines, "licenses & certifications", ["skills", "experience", "education", "courses", "honors & awards", "volunteer experience", "projects"])
    .filter((l) => l.length > 3).slice(0, 12);
  r.awards = liSection(lines, "honors & awards", ["skills", "experience", "education", "courses", "licenses & certifications", "volunteer experience", "projects"])
    .filter((l) => l.length > 3).slice(0, 12);

  r.skills = Array.from(skills).slice(0, 24);
  return r;
}
