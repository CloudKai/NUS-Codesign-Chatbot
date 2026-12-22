# Documentation

Start with the [local setup](../README.md) to run the app offline.

## Use the app

- [Student guide](guides/STUDENT_GUIDE.md): start a project, the two modes, the five stages and Review
- [Lecturer guide](guides/LECTURER_GUIDE.md): class overview, student workspaces and research review
- [How reviews work](REVIEWS.md): stage suggestions, stage feedback, Review tabs, the project brief and Deep Review
- [API overview](API.md): route groups, streaming events, auth and errors
- [AI agent reference](AI_REFERENCE.md): rules, module map and recipes for coding agents

## Understand the system

- [Architecture and package ownership](LOCAL_DEMO_IMPLEMENTATION.md)
- [Database and migrations](DATABASE.md)
- [Identity, guest access, and course material security](SECURITY_BOUNDARIES.md)
- [Repository privacy inventory and publication review queue](security/PUBLIC_REPOSITORY_CONTENT_AUDIT.md)
- [Retrieval and citations](RAG_ARCHITECTURE.md) and [prompt architecture](PROMPT_ARCHITECTURE.md)
- [Coach context budgets and memory research](operations/COACH_CONTEXT_RESEARCH.md)
- [Product brief](../PRODUCT.md), [glossary](../GLOSSARY.md), [React design](../frontend/DESIGN.md), and [Streamlit design](../DESIGN.md)

## Develop and test

- Approved specs for [stage feedback in Summary](specs/STAGE_REVIEW_SUMMARY.md) and [starred messages](specs/STARRED_MESSAGES.md); the earlier ["Improve my design" spec](specs/IMPROVE_MY_DESIGN.md) is superseded by the two-mode composer; [bookmark implementation evidence](specs/STARRED_MESSAGES_HANDOFF.md)
- [Contribution and issue workflow](CONTRIBUTING.md) and [implementation status](IMPLEMENTATION_STATUS.md)
- [Approved architecture-completion spec and 53 local TDD tickets](../.scratch/architecture-completion/README.md)
- [Whole-chat project brief and clean Summary](specs/PROJECT_BRIEF_HANDOFF.md)
- [Normal/edited LLM reply streaming and AgentCore rollout](specs/REPLY_STREAMING_HANDOFF.md)
- [Testing and mock load probes](TESTING.md); [Review refinement evidence](specs/REVIEW_REFINEMENTS_HANDOFF.md)
- [Architecture audit, improvement milestones and baseline measurements](operations/ARCHITECTURE_IMPROVEMENTS.md)
- [Co-design Chatbot audit and phased implementation plan](operations/CO_DESIGN_CHATBOT_AUDIT.md) and [reusable audit skill](../codesign-chatbot-audit/SKILL.md)
- [Fast Chat evaluation review workflow](operations/FAST_CHAT_EVAL_REVIEW.md)
- [Retrieval evaluation](RETRIEVAL_EVAL.md)

## Deploy

- [AWS deployment runbook](deploy/AWS_STATELESS_EC2.md)
- [AWS architecture proposal](deploy/AWS_ARCHITECTURE_PROPOSAL.md) (single self-healing app tier, templates in `infra/aws/`)
- [Terraform stacks, one per course module](../infra/terraform/README.md) (new account or second module: buckets, DSQL, Cognito, Knowledge Base, AgentCore runtime, CloudFront, app tier)
- [Production release checklist](PRODUCTION_RELEASE_CHECKLIST.md)
- [Deployment version manifest and Mantle safety verification](deploy/DEPLOYMENT_SAFETY_RECORD.md)
- [Coordinated release and rollback rehearsal (ticket 51)](deploy/COORDINATED_RELEASE_REHEARSAL.md)
- [Model providers](providers/MODEL_PROVIDERS.md)
- [Required course Knowledge Base filters](KB_REQUIRED_MODE_RUNBOOK.md)

## Run the classroom

- [Capacity and recovery rehearsal](operations/CLASSROOM_CAPACITY_GATE.md)
- [Complete-workspace backup and recovery rehearsal](operations/WORKSPACE_RECOVERY_REHEARSAL.md)
- [Gemma latency research and benchmark plan](operations/GEMMA_LATENCY_RESEARCH.md)
- [Bedrock Fast Chat model comparison](operations/FAST_CHAT_MODEL_RESEARCH.md)
- [AgentCore V2 cost and value for two classes](operations/AGENTCORE_V2_TWO_CLASS_VALUE.md)
- [AgentCore V2 live comparison and rollback](operations/AGENTCORE_V2_LIVE_COMPARISON.md)
- [Chat progress feedback and cold-start messaging research](operations/CHAT_PROGRESS_FEEDBACK_RESEARCH.md)
- [Frontend stack choices for chat feedback and data loading](operations/FRONTEND_STACK_RESEARCH.md)
- [Editor and canvas UI framework research](operations/EDITOR_UI_FRAMEWORK_RESEARCH.md) (keep Tiptap and React Flow; optional Tiptap UI, React Flow UI and shared controls)
- [Bedrock workshop, multimodal retrieval, and chatbot latency research](operations/BEDROCK_WORKSHOP_AND_CHATBOT_RESEARCH.md)
- [Readiness decisions, post-credit hosting, and a second module](operations/CLASSROOM_READINESS_DECISIONS.md)
- [Cost accounting](COST_ACCOUNTING.md) and [generation admission](GENERATION_ADMISSION.md)
- [Research data reset](operations/RESEARCH_DATA_RESET.md)

## Study

- [Learning handbook](learning/README.md) and [code-derived reference generator](learning/README.md#generate-the-code-derived-reference)
- [Learning measures and research coding](LEARNING_BASELINE.md)
- [Stakeholder system overview (PowerPoint)](CDE2300_Design_Thinking_Companion_System_Documentation.pptx)
