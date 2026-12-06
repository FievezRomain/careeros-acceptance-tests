# CareerOS functional business-rule catalog

Status: V1 baseline. This document contains functional rules only. Technical design and deployment are deliberately excluded.

## Accounts and user control

| ID | Business rule |
| --- | --- |
| BR-ACC-001 | A person must be signed in before accessing their CareerOS workspace. |
| BR-ACC-002 | A person can see and change only their own profile, opportunities, resumes, applications, messages and results. |
| BR-ACC-003 | A person can request an export of the information they supplied and the career artifacts created for them. |
| BR-ACC-004 | A person can request deletion of their CareerOS account; the product explains what is deleted immediately and what must be retained for a stated legal or audit reason. |
| BR-ACC-005 | A person must explicitly choose whether optional communication channels may be used. Refusing an optional channel cannot block the core product. |
| BR-ACC-006 | A person can use the web interface in English or French, change the language from the interface, and keep that preference in the same browser. All product-authored interface text and locale-sensitive dates and numbers follow the selected language. |
| BR-ACC-007 | A person can resume their Web workspace in the same browser within five days of their last use. Returning to the workspace or interacting with it restarts the inactivity window. Background activity does not extend it. After inactivity, sign-out or session revocation, protected access requires a valid sign-in. |

## Professional profile and evidence

| ID | Business rule |
| --- | --- |
| BR-PRO-001 | A profile can contain identity details, contact details, target roles, locations, work preferences, experiences, education, skills, languages and certifications. |
| BR-PRO-002 | A profile fact is either user-confirmed or unconfirmed; generated text never becomes a confirmed fact without the person's approval. |
| BR-PRO-003 | Every material profile fact records its origin, such as direct entry, imported resume or later user correction. |
| BR-PRO-004 | End dates cannot precede start dates, and an item marked current has no past end date. |
| BR-PRO-005 | A skill may include a self-declared level and supporting experiences, but CareerOS must not present a self-declaration as an independent certification. |
| BR-PRO-006 | Removing or correcting a profile fact does not silently rewrite resumes or applications that were already approved; those artifacts retain the snapshot used to create them. |
| BR-PRO-007 | Before generating an application artifact, CareerOS identifies missing facts required for that artifact and asks for confirmation instead of inventing them. |
| BR-PRO-008 | A person can activate, pause and resume an owned automatic opportunity search with explicit criteria, timezone and daily search window; every material criteria change creates an immutable version. |
| BR-PRO-009 | Role, skill, experience, location, work-preference and search-criteria changes request rematching, while contact-only and presentation-only changes do not. |
| BR-PRO-010 | Opportunity retrieval receives only a minimum provider-neutral search signature and may be shared only for exactly equivalent normalized search dimensions; individual criteria are never averaged or weakened. |
| BR-PRO-011 | A signed-in person can download their current profile facts, retained snapshots and search criteria history. The download is restricted to their account and tenant and excludes operational records. |
| BR-PRO-012 | A projector authorized for an account and tenant can resume reading committed match-relevant Profile changes from its last processed position. Each position stays stable on replay. |
| BR-PRO-013 | A person may save an active search with no role hints. Structured sources remain available, and open-web discovery uses role hints when present. |
| BR-PRO-014 | A person using hybrid search may set a minimum of weekly remote days or a maximum of monthly on-site days as a preference or a requirement. The owned search preserves the cadence in its criteria version. |
| BR-PRO-015 | A person may save, edit or clear a private career direction without AI. AI suggestions must quote the note. An objective remains a preference, and suggested facts enter the owned evidence only after explicit user confirmation. The note and private evidence stay outside public discovery. |
| BR-PRO-016 | CareerOS can suggest role families from owner-confirmed profile evidence and approved preferences. Only role families the owner retains enter the public retrieval signature. A search with no role hints remains available through structured sources. |

## Job opportunities

| ID | Business rule |
| --- | --- |
| BR-JOB-001 | A person can record an opportunity manually from a title, employer, description and source reference. |
| BR-JOB-002 | A detected opportunity records where and when it was found and preserves the source wording needed to understand the result. |
| BR-JOB-003 | Repeated discoveries of the same role from the same employer are grouped when they represent the same opportunity; the person can separate them if the grouping is wrong. |
| BR-JOB-004 | A materially changed source creates a new opportunity version and does not silently overwrite the version used by an existing application. |
| BR-JOB-005 | An opportunity can be marked saved, ignored, expired or converted into an application. Ignored and expired opportunities are excluded from active recommendations. |
| BR-JOB-006 | CareerOS distinguishes information stated by the source from information inferred or left unknown. A link awaiting verification identifies its unknown fields. Drafting a resume for that opportunity requires verified or explicitly imported full text. |
| BR-JOB-007 | A newly detected opportunity is notified only when it is not a duplicate, is still actionable and meets the person's saved criteria or notification threshold. |
| BR-JOB-008 | A projector authorized for an account and tenant can resume reading committed Job discovery events from its last processed position. Each position stays stable on replay, and unchanged rediscovery adds no event. |

## Matching and recommendations

| ID | Business rule |
| --- | --- |
| BR-MAT-001 | A match compares one immutable opportunity version with one confirmed profile snapshot. Recommendation evaluation also pins the criteria version. Replaying those inputs with the same matcher version reuses the evaluation. The job detail shows an explanation only for its displayed opportunity version. |
| BR-MAT-002 | A match result identifies satisfied, partially satisfied, missing and unknown requirements. |
| BR-MAT-003 | Every positive or negative finding is supported by an opportunity statement and, when applicable, a confirmed profile fact. |
| BR-MAT-004 | Unknown information is not treated as either satisfied or missing. |
| BR-MAT-005 | Mandatory requirements weigh more than optional preferences, and a hard eligibility conflict is shown separately from the overall score. |
| BR-MAT-006 | A score is an aid to prioritization, not a promise of interview or employment. The interface must state this limitation. |
| BR-MAT-007 | The person can correct an incorrectly extracted requirement; a correction produces a new result without rewriting the earlier result. |
| BR-MAT-008 | The person's current criteria determine eligibility and ordering. A relevant profile, criteria or opportunity change reevaluates affected recommendations. Contact-only changes do not. The personalized list preserves the resulting order. The person can inspect the evidence and reason for inclusion or exclusion. |
| BR-MAT-009 | A full-text opportunity version's completed requirement extraction is reused across profile evaluations that share that version. A link awaiting verification is not submitted for extraction. |
| BR-MAT-010 | A supported minimum in a verified, unambiguous offer statement is compared with a confirmed profile value on the same scale. A confirmed shortfall on a mandatory minimum is a hard conflict. An unknown value remains unassessed. |
| BR-MAT-011 | Role hints can prioritize equally suitable opportunities. An opportunity remains eligible for recommendation regardless of whether its title matches a role hint. Explicit exclusions retain their own effect. |
| BR-MAT-012 | Matching compares hybrid cadence only against comparable, explicitly stated evidence. A known mismatch with a required cadence prevents eligibility. A preferred cadence can improve ordering, and missing or incomparable information remains visible as unknown. |
| BR-MAT-013 | Matching can explain direction alignment from verified offer titles and owner-approved role families. Direction alignment does not change profile compatibility or eligibility, and missing support remains visible as unknown. |

## Resume and application documents

| ID | Business rule |
| --- | --- |
| BR-RES-001 | A generated resume may use only confirmed facts from the selected profile snapshot. Each draft entry identifies its source fact, and a request for an unavailable or unconfirmed fact is rejected. |
| BR-RES-002 | CareerOS may rephrase a confirmed fact but must not invent an employer, title, date, result, metric, skill, certification or responsibility. Generation accepts source identifiers and rejects caller-supplied resume claims. |
| BR-RES-003 | A generated resume identifies its profile snapshot and, for a targeted resume, the owned opportunity version used to create it. |
| BR-RES-004 | The person reviews and explicitly approves a resume version before it can be included in an external application. |
| BR-RES-005 | Editing a generated resume creates a new version and preserves the previously approved version. |
| BR-RES-006 | A resume cannot be presented as current when a referenced profile fact was later withdrawn or corrected; CareerOS warns the person and offers regeneration. |
| BR-RES-007 | Exported documents must not contain internal scores, hidden prompts, internal comments or unrelated personal information. |
| BR-RES-008 | A resume retains an immutable, ordered history of registered versions. Each version records its profile snapshot, optional opportunity version and artifact metadata. Retrying the same registration returns the original version. |
| BR-RES-009 | Exporting a grounded resume produces a text-extractable PDF and DOCX with the same content, registered together on one immutable version. The owner can download either artifact from that version. |
| BR-RES-010 | Creating a resume from a recommendation pins its evaluation, opportunity, profile and criteria versions. The draft traces selected facts to source-stated requirements and flags missing facts for confirmation. An explicit approval applies to the reviewed version, and package eligibility also requires current facts. |
| BR-RES-011 | A signed-in person can enumerate their retained resume versions, provenance and approval receipts in their account and tenant and download available PDF and DOCX files from those versions. |

## ATS assessment

| ID | Business rule |
| --- | --- |
| BR-ATS-001 | An ATS assessment applies to the final owned, immutable PDF or DOCX export. Extraction identifies its exact resume version, format and content digest. |
| BR-ATS-002 | Structural findings and relevance findings are reported separately. |
| BR-ATS-003 | Every finding identifies the affected content, the rule applied and a concrete correction when one is available. Structural findings locate the affected content by document scope or extracted line. |
| BR-ATS-004 | A technical score reflects only the published, versioned CareerOS checks applicable to the artifact and is never described as the score of a named employer's ATS. |
| BR-ATS-005 | An export with missing or unreadable text produces an explicit inconclusive result limited to its artifact identifiers and a reason. |
| BR-ATS-006 | An assessment applies to the exact resume version, format and artifact digest. A relevance assessment also identifies the exact offer version and requirement evidence. Regenerating or editing a document invalidates the previous assessment for the new version. |
| BR-ATS-007 | CareerOS never guarantees that a document will pass every recruitment system or lead to an interview. |
| BR-ATS-008 | A relevance report compares source-quoted requirement terms from the selected, owned offer version with wording in the final resume. It identifies located mentions and terms not located. Unreadable documents, links awaiting verification, and unavailable or changed offer evidence produce an inconclusive result or an explicit unavailable response. |
| BR-ATS-009 | ATS reports confirmed mandatory qualification shortfalls as errors that can affect eligibility. It uses a Matching evaluation for the exact offer and the confirmed profile snapshot behind the final resume. Missing, optional or stale qualification evidence cannot produce an eligibility error. |
| BR-ATS-010 | From a resume PDF preview, the owner can run the technical and offer checks for that exact version and see their evidence and limitations. A report for another export or offer is unavailable in the review. Regeneration opens the new version with its own assessment and requires its own approval. |

## Applications and lifecycle

| ID | Business rule |
| --- | --- |
| BR-APP-001 | A person has at most one active application per opportunity group, including across versions of the same offer, unless the person explicitly confirms that a separate application is intended. |
| BR-APP-002 | An application starts as a draft and follows the states draft, ready for approval, submitted, acknowledged, interview, offer, rejected, withdrawn or archived. Creation cannot select a later state. |
| BR-APP-003 | A transition records when it happened, who or what reported it and any user-visible note. Manual history keeps the previous and resulting statuses in recording order. |
| BR-APP-004 | A submitted state requires either an explicit user confirmation or a supported provider confirmation. Preparing documents alone never means submitted. A manual submission declaration records the reported status. |
| BR-APP-005 | Rejected, withdrawn and archived are terminal for the current phase. Explicit reopening starts a new draft phase while preserving earlier history. |
| BR-APP-006 | An interview may contain several stages, dates and contacts without losing the application's overall interview state. |
| BR-APP-007 | An offer records the date received and the person's decision separately; an offer is not automatically accepted. |
| BR-APP-008 | A meaningful externally reported status change is shown to the person and can trigger a notification according to their preferences. |
| BR-APP-009 | A person can correct a wrong status while preserving that a correction occurred. A correction to the current status links to its latest manual change and preserves the original report. |
| BR-APP-010 | The owner must explicitly approve the exact offer version and current, approved resume PDF before the package may be used. The receipt preserves the actor, timestamp and immutable package references. A changed PDF requires a separate approval. Recording an approval does not submit the application. |
| BR-APP-011 | The person can browse only their own applications in reverse creation order, open their pinned offers and status history, and select an application for the exact offer version when preparing a package. |
| BR-APP-012 | A signed-in person can retrieve all retained approval receipts for an application they own in their tenant, preserving the exact package and approval evidence. |

## Messages, follow-ups and notifications

| ID | Business rule |
| --- | --- |
| BR-COM-001 | CareerOS may prepare a message draft. Delivery requires approval of the reviewed text, recipients and channel, followed by explicit confirmation at delivery time. |
| BR-COM-002 | Approval applies to one concrete message version and cannot be reused after the content, recipient or attachment changes. A revised draft requires approval of the new version. |
| BR-COM-003 | A repeated delivery request for the same approved message must not create a duplicate. Replaying the same request returns the original receipt. |
| BR-COM-004 | A failed delivery remains distinguishable from a delivered message. Its receipt explains the reason and whether retrying the same delivery is safe. |
| BR-COM-005 | A follow-up becomes due from the latest recorded application activity and the person's chosen delay. A terminal status cancels the follow-up. The application must still be eligible for the same activity when the workflow confirms delivery. |
| BR-COM-006 | A due follow-up prepares or recovers one draft for that application activity. Reminders and drafts require no delivery approval. Delivery of the reviewed draft requires approval and a separate explicit confirmation. |
| BR-COM-007 | The person can enable or disable each notification category and delivery channel independently. Telegram starts disabled and enabling it requires explicit consent. |
| BR-COM-008 | In-app history and Telegram Bot delivery are the V1 notification channels. Email is not used. A Telegram delivery request is eligible only with current opt-in and an active confirmed association. |
| BR-COM-009 | Equivalent events with occurrence times within fifteen minutes share one notification plan for that account and tenant. An event replay keeps its original outcome. |
| BR-COM-010 | Quiet hours defer non-urgent notifications until the next allowed period; CareerOS has no V1 event that overrides quiet hours as an emergency. |
| BR-COM-011 | A notification gives the reason for the notification and a direct link to the related opportunity or application. Recommendation notices identify a newly matching opportunity and link to its pinned offer. |
| BR-COM-012 | Disabling a channel stops future sends through that channel. The effective plan excludes that channel from pending notifications without deleting existing opportunities, applications or in-app history. |
| BR-COM-013 | Provider fees, unavailable channels or provider rejection must not cause a silent loss: the notification remains visible in-app and its external delivery state is shown. |
| BR-COM-014 | Telegram linking begins with a private CareerOS bot start. The person confirms a single-use code from their signed-in CareerOS account within ten minutes. The person can revoke the association at any time. |
| BR-COM-015 | An external notification and its delivery request carry only the reason and link required to understand the notification. The internal request also provides its delivery identifiers and destination separately from the content. Resume text, message bodies and private application notes stay in CareerOS. |
| BR-COM-016 | The owner can preview the exact text, intended recipients and channel of each immutable message draft version. Editing creates a new version and preserves the earlier preview. Creation and preview leave the message in draft. |
| BR-COM-017 | When daily digest is enabled, eligible notifications for the same account and next allowed local digest time share one digest group. Quiet hours still apply. |
| BR-COM-018 | Each Telegram recommendation request allows one send at a time. Only an explicit rate limit permits another attempt, after its stated delay and a fresh consent, link and timing check. CareerOS allows at most three attempts and shows an uncertain outcome when delivery cannot be confirmed. |
| BR-COM-019 | A signed-in person can retrieve all retained message draft versions and their approval and delivery receipts in their own account and tenant. |

## Analytics and progress insights

| ID | Business rule |
| --- | --- |
| BR-ANA-001 | Progress counts use published lifecycle milestones. Detected counts first qualifying recommendations. Applied, interviewed and offered count the corresponding observed application states. Saved and accepted require explicit save and acceptance facts. |
| BR-ANA-002 | A missing source or unresolved history leaves the affected analytics unavailable. An observed and usable source can report zero when its first milestones fall outside the selected period or when the stage has not been reached. The dashboard distinguishes both states, including resume validation while its lifecycle source is unavailable. |
| BR-ANA-003 | Conversion rates state their numerator, denominator and UTC period. An application conversion follows the same applications from a first source milestone to a later first target milestone in the same period. Missing cohort data or a zero denominator makes the rate unavailable. The dashboard lets the person select inclusive UTC dates for that report. |
| BR-ANA-004 | One application contributes its first effective occurrence of a lifecycle milestone, even across repeated reports or reopened phases. |
| BR-ANA-005 | Correcting an application state updates future analytics for the original occurrence period and preserves both the original observation and the correction. |
| BR-ANA-006 | Analytics never expose resume text, message bodies or another person's data. The dashboard clears the prior report when the requested scope changes or authorization is denied. |
| BR-ANA-007 | Insights explain their scope and cannot be presented as a hiring probability or employment guarantee. The dashboard displays the selected period and identifies the figures as recorded activity from the person's own account. |
| BR-ANA-008 | Analytics retains one observation per lifecycle fact. Replaying the same fact leaves the record unchanged. A correction is preserved separately, even if it arrives before the original observation. |

## Generated suggestions and human decisions

| ID | Business rule |
| --- | --- |
| BR-AI-001 | Generated suggestions are visibly identified as suggestions until accepted by the person. |
| BR-AI-002 | A generated result that lacks required evidence is rejected or marked inconclusive rather than treated as a fact. |
| BR-AI-003 | Changing the generation provider must not change the business meaning of approvals, ownership, evidence or application states. |
| BR-AI-004 | The person can reject a suggestion without changing the confirmed facts that produced it. |
| BR-AI-005 | CareerOS does not make irreversible career decisions, submit applications or contact third parties solely from a generated recommendation. |

## Rule evolution

| ID | Business rule |
| --- | --- |
| BR-GOV-001 | A user story that changes observable product behavior names every business rule it adds, changes or deprecates. |
| BR-GOV-002 | A changed business meaning receives a new rule identifier; the former rule remains traceable as deprecated. |
| BR-GOV-003 | A V1 rule is considered regression-protected when an executable acceptance scenario references it, unless the catalog explicitly records a justified manual check. |
