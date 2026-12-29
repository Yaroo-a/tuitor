# STATUS

Генерується `node scripts/tasks.mjs`. Редагує лише оркестратор (головна сесія). Статуси: todo · in-progress · review · done · blocked.

Готово: **107 / 217**

| ID | Назва | Роль | M | Розмір | Залежності | Статус | Примітка (гілка, PR, блокер) |
|---|---|---|---|---|---|---|---|
| ARCH-01 | Monorepo scaffold | architect | M0 | M | — | done | PR #1 |
| ARCH-02 | Agent definitions & CLAUDE.md | architect | M0 | S | ARCH-01 | done | tuitor#29 |
| SPIKE-01 | Pen pressure in Electron + tldraw on Linux/Wayland | board-engine | M0 | M | ARCH-01 | done | PR #4 (tldraw no-go; тиск — у SPIKE-04) |
| SPIKE-02 | agy acp + MCP roundtrip | agent-bridge | M0 | M | ARCH-01 | done | PR #3 |
| SPIKE-03 | Claude Code (+Codex) via ACP adapters | agent-bridge | M0 | S | SPIKE-02 | done | PR #6 (Claude go; Codex жовтий — codex login) |
| SPIKE-04 | Own board engine (MIT stack) | board-engine | M0 | M | SPIKE-01 | done | PR #7 (дослідження; основа — Excalidraw, SPIKE-05) |
| SPIKE-05 | Excalidraw integration + tutor layer | board-engine | M0 | M | SPIKE-04 | done | PR #9 (Excalidraw go) |
| CONTRACT-01 | Board primitives schemas | architect | M0 | M | ARCH-01 | done | PR #2 |
| CONTRACT-02 | Events, IPC, config | architect | M0 | S | ARCH-01 | done | PR #16 (Antigravity) |
| CONTRACT-03 | SQLite schema | architect | M0 | M | ARCH-01 | done | PR #8 (Antigravity) |
| CONTRACT-04 | MCP tool catalog + AgentProvider | architect | M0 | M | CONTRACT-01, SPIKE-02 | done | PR #5 (Antigravity) |
| CONTRACT-05 | Lesson, task, verdict, concepts, plan schemas | architect | M0 | M | ARCH-01 | done | PR #10 (Antigravity) |
| CONTRACT-06 | Provider contract alignment after SPIKE-03 | architect | M0 | S | CONTRACT-04, SPIKE-03 | done | PR #13 (Antigravity) |
| CONTRACT-07 | Answer input and review tolerance | architect | M1 | S | CONTRACT-05, CHECK-01 | done | tuitor#4 (Antigravity), tuitor#5 |
| CONTRACT-08 | Micro-task registration and tool results | architect | M1 | S | CONTRACT-05, LESSON-01 | done | tuitor#7 (Antigravity) |
| CONTRACT-09 | Turn channel, board timeout and expiry | architect | M1 | S | CONTRACT-08 | done | tuitor#17 (Antigravity) |
| SHELL-01 | Electron skeleton | architect | M1 | M | ARCH-01, SPIKE-01 | done | PR #22 |
| SHELL-02 | Config loader, event bus, typed IPC | architect | M1 | M | SHELL-01, CONTRACT-02 | done | PR #25 (Antigravity) |
| SHELL-03 | Service host | architect | M1 | M | SHELL-02, STORE-01, AGENT-03, AGENT-01 | done | tuitor#3 |
| SHELL-05 | Config error wiring in main | architect | M1 | S | CONTRACT-07, SHELL-03 | done | tuitor#9 (Antigravity) |
| SHELL-06 | Desktop leak boundary | architect | M1 | S | AGENT-04, LESSON-07 | done | tuitor#16 (Antigravity) |
| SHELL-07 | Turn queue, session intent, board timeout | architect | M1 | M | CONTRACT-09, SHELL-06 | done | tuitor#21 |
| SHELL-08 | Lesson host: start, stop, tool reports | architect | M1 | M | SHELL-07, AGENT-05, LESSON-09 | done | tuitor#24 |
| SHELL-09 | Check flow in main | architect | M1 | S | SHELL-08 | done | tuitor#25 |
| STORE-01 | SQLite layer + library layout | data-ingest | M1 | M | CONTRACT-03, CONTRACT-02 | done | PR #19 |
| BOARD-01 | Board engine + tutor/student layers | board-engine | M1 | M | SPIKE-05, CONTRACT-01 | done | PR #14 |
| BOARD-02 | Pen pressure & smoothing | board-engine | M1 | S | BOARD-01 | done | tuitor#2 |
| BOARD-03 | Layout engine | board-engine | M1 | M | CONTRACT-01 | done | PR #18 (Antigravity) |
| BOARD-04 | Frame + Text/KaTeX primitives | board-engine | M1 | S | BOARD-01, BOARD-03 | done | PR #21 (Antigravity) |
| BOARD-05 | Function curve with parameter animation | board-engine | M1 | M | BOARD-04 | done | PR #26 (Antigravity + Claude) |
| BOARD-06 | Answer frame + confidence + frame snapshot | board-engine | M1 | M | BOARD-02, BOARD-04, CONTRACT-05 | done | tuitor#6 |
| BOARD-07 | Verdict overlay | board-engine | M1 | S | BOARD-06 | done | tuitor#13 (Antigravity) |
| BOARD-13 | Verdict knows the answer changed | board-engine | M1 | S | BOARD-07 | done | tuitor#19 (Antigravity) |
| BOARD-14 | Pen on start, answer frame in view | board-engine | M1 | S | BOARD-13 | done | tuitor#27 |
| BOARD-17 | Verdict in view | board-engine | M1 | S | BOARD-14 | done | tuitor#30 |
| AGENT-01 | ACP client core + chat stream | agent-bridge | M1 | M | SPIKE-02, CONTRACT-04 | done | PR #11 |
| AGENT-02 | Providers: antigravity, claude-code | agent-bridge | M1 | S | AGENT-01, SPIKE-03 | done | PR #17 |
| AGENT-03 | MCP server skeleton + renderer bridge | agent-bridge | M1 | M | CONTRACT-04, CONTRACT-02 | done | PR #20 (Antigravity) |
| AGENT-04 | MCP board tools (M1) | agent-bridge | M1 | S | AGENT-03, BOARD-04, BOARD-05, BOARD-06 | done | tuitor#14 |
| AGENT-05 | Host tools in the MCP server | agent-bridge | M1 | S | AGENT-01, AGENT-04, CONTRACT-09 | done | tuitor#22 (Antigravity) |
| CHECK-01 | Local checkers | learning-engine | M1 | S | CONTRACT-05 | done | PR #12 (Antigravity) |
| LESSON-01 | Template loader + minimal runner | learning-engine | M1 | M | CONTRACT-05, CONTRACT-04 | done | PR #15 |
| LESSON-07 | Runner and prompts on CONTRACT-08 | learning-engine | M1 | S | CONTRACT-08, LESSON-01 | done | tuitor#10 (Antigravity) |
| LESSON-08 | Runner check lifecycle and check prompt | learning-engine | M1 | M | LESSON-07 | done | tuitor#18 (Antigravity) |
| LESSON-09 | One checkable task per stage | learning-engine | M1 | S | LESSON-08 | done | tuitor#23 (Antigravity) |
| UI-01 | Design system, themes, lesson layout | ui-pet | M1 | M | SHELL-01 | done | PR #24 |
| UI-02 | Chat panel | ui-pet | M1 | M | UI-01, AGENT-01 | done | tuitor#1 |
| UI-11 | Chat hides tool payloads | ui-pet | M1 | S | UI-02, CONTRACT-08 | done | tuitor#11 (Antigravity) |
| UI-12 | Board command bridge in the renderer | ui-pet | M1 | S | BOARD-06, SHELL-02 | done | tuitor#15 (Antigravity) |
| UI-13 | Board bridge: expired commands, curve ids | ui-pet | M1 | S | CONTRACT-09, UI-12 | done | tuitor#20 (Antigravity) |
| UI-14 | Lesson wiring in the renderer | ui-pet | M1 | M | CONTRACT-09, BOARD-13, UI-13, SHELL-09 | done | tuitor#26 |
| QA-01 | Testkit: fake ACP agent + e2e harness | qa | M1 | M | CONTRACT-04, SHELL-01 | done | PR #23 |
| QA-02 | M1 vertical slice e2e | qa | M1 | S | AGENT-05, UI-02, LESSON-01, SHELL-03, UI-12, SHELL-06, SHELL-09, UI-14, BOARD-14 | done | tuitor#28; гейт M1 прийнято людиною 2026-12-29 |
| CONTRACT-10 | Lesson screen contracts | architect | M2 | S | CONTRACT-09 | done | tuitor#32 |
| CONTRACT-11 | Courses and sources | architect | M2 | M | CONTRACT-09 | done | tuitor#36 |
| CONTRACT-12 | Chat outside a lesson | architect | M2 | S | CONTRACT-10 | done | tuitor#37 |
| CONTRACT-13 | Hint request | architect | M2 | S | CONTRACT-10 | done | tuitor#38 |
| CONTRACT-14 | Moodle connection channels | architect | M2 | S | CONTRACT-11, INGEST-02 | in-progress | Claude · tuitor#85: APPROVE, конфлікт із #83 |
| CONTRACT-21 | Board save channels | architect | M2 | S | BOARD-12, CONTRACT-17 | done | tuitor#67 |
| CONTRACT-15 | Language settings | architect | M2 | S | CONTRACT-10 | done | tuitor#44 |
| CONTRACT-16 | Tool identity of agy 1.6 | architect | M1 | S | CONTRACT-15 | done | tuitor#53 |
| SHELL-14 | Window size with enlarged text | architect | M1 | S | SHELL-13 | done | tuitor#54 |
| SHELL-15 | Tutor language in lessons | architect | M2 | S | LESSON-11, SHELL-14 | done | tuitor#75 |
| SHELL-25 | No system menu bar | architect | M2 | S | SHELL-04 | done | tuitor#75 |
| SHELL-26 | Moodle source in the app | architect | M2 | S | INGEST-03, SHELL-17, INGEST-07, INGEST-09, SHELL-34 | todo |  |
| SHELL-34 | Keep the student's file when a source is removed | architect | M2 | S | INGEST-09 | todo |  |
| SHELL-32 | Data sources in main | architect | M2 | S | CONTRACT-14, DATA-01 | todo |  |
| CONTRACT-17 | Contracts for the approved design | architect | M2 | M | CONTRACT-15, SHELL-13 | done | tuitor#57 |
| CONTRACT-18 | Experience contracts | architect | M2 | S | CONTRACT-17 | todo |  |
| CONTRACT-19 | Pet character, approach and voice | architect | M2 | S | CONTRACT-17 | todo |  |
| SHELL-16 | Delete a course | architect | M2 | S | CONTRACT-17 | todo |  |
| SHELL-17 | Moodle sign-in | architect | M2 | M | INGEST-02, CONTRACT-14 | todo |  |
| SHELL-18 | Save and reopen the board | architect | M2 | M | CONTRACT-21, SHELL-14, UI-40, CONTRACT-25 | done | tuitor#83 |
| SHELL-27 | Restore boards in the window | architect | M2 | M | SHELL-18, UI-42 | todo |  |
| UI-42 | Texts for past boards in a lesson | ui-pet | M2 | S | UI-40 | done | tuitor#82 |
| QA-08 | E2E: boards survive a restart | qa | M2 | S | SHELL-27 | todo |  |
| SHELL-04 | Hotkeys + external tools detection | architect | M2 | S | SHELL-02 | done | tuitor#62 |
| SHELL-10 | Course and source service | architect | M2 | M | CONTRACT-11, SHELL-03 | done | tuitor#42 |
| SHELL-13 | Course service follow-ups | architect | M2 | S | SHELL-10 | done | tuitor#48, tuitor#49 |
| SHELL-11 | Course chat host | architect | M2 | M | CONTRACT-12, AGENT-06 | todo |  |
| SHELL-12 | Lesson state push | architect | M2 | S | CONTRACT-10, LESSON-02, LESSON-03 | todo |  |
| BOARD-15 | Board chrome for the lesson mockup | board-engine | M2 | M | BOARD-14, CONTRACT-10 | done | tuitor#47 |
| BOARD-08 | Real data series primitive | board-engine | M2 | M | BOARD-03, DATA-03, CONTRACT-14, SHELL-32 | todo |  |
| BOARD-09 | Slide with annotations | board-engine | M2 | M | BOARD-03, INGEST-01, SHELL-35, BOARD-34 | todo | чекає SHELL-35: зображення сторінки PDF |
| BOARD-10 | Image primitive | board-engine | M2 | M | BOARD-03, DATA-01, SHELL-32 | todo | у черзі агента дошки |
| BOARD-34 | Annotation primitive | board-engine | M2 | S | BOARD-03 | in-progress | Claude · у черзі агента дошки після BOARD-33 |
| SHELL-35 | Page image of a PDF | architect | M2 | M | INGEST-01 | todo |  |
| BOARD-11 | Diagram (blocks/arrows + Mermaid) | board-engine | M2 | M | BOARD-03 | done | tuitor#70 |
| BOARD-12 | Board persistence | board-engine | M2 | S | BOARD-01 | done | tuitor#55 |
| BOARD-19 | Answer frame title in both languages | board-engine | M2 | S | UI-21 | done | tuitor#74 |
| BOARD-18 | Student pen colour | board-engine | M2 | S | CONTRACT-17 | done | tuitor#77 |
| BOARD-20 | Tools stay selected, thinner strokes | board-engine | M1 | M | BOARD-15 | done | tuitor#61 |
| AGENT-06 | MCP tools (M2): board rest + materials | agent-bridge | M2 | M | AGENT-03, BOARD-08, BOARD-09, BOARD-10, BOARD-11, STORE-02, UI-41 | todo |  |
| AGENT-07 | Context economy | agent-bridge | M2 | M | AGENT-01, LESSON-02 | todo |  |
| AGENT-08 | Usage, limits, resume, Codex | agent-bridge | M2 | M | AGENT-02, BOARD-12, LESSON-04 | todo |  |
| STORE-02 | FTS index + search API | data-ingest | M2 | M | STORE-01, INGEST-01 | done | tuitor#43 |
| INGEST-01 | PDF & pptx processing | data-ingest | M2 | M | STORE-01 | done | tuitor#34 |
| INGEST-02 | Moodle API client | data-ingest | M2 | M | STORE-01, SHELL-04 | done | tuitor#69 |
| INGEST-03 | Moodle incremental sync: files & links | data-ingest | M2 | M | INGEST-02, SHELL-13 | done | tuitor#73; підключення в main — SHELL-26 |
| INGEST-04 | Moodle assignments & exam dates | data-ingest | M2 | S | INGEST-03 | in-progress | Claude · task/INGEST-04-deadlines · in04 |
| INGEST-05 | YouTube subtitles + term reconciliation | data-ingest | M2 | M | INGEST-03, INGEST-01 | todo |  |
| BOARD-16 | Answers without a pen | board-engine | M2 | S | BOARD-14 | done | tuitor#31 |
| LESSON-10 | Answer form per task | learning-engine | M2 | M | LESSON-02, CONTRACT-23, AGENT-10 | todo |  |
| LESSON-11 | Tutor language | learning-engine | M2 | S | LESSON-07, CONTRACT-15 | done | tuitor#51 |
| LESSON-12 | Pet character and teaching approaches | learning-engine | M2 | M | LESSON-11, CONTRACT-19 | todo |  |
| INGEST-06 | Folder, file and link sources | data-ingest | M2 | M | INGEST-01, CONTRACT-11, SHELL-13 | in-progress | Claude · у черзі агента даних після INGEST-04 |
| INGEST-07 | Text of synced files | data-ingest | M2 | S | INGEST-01, INGEST-03 | done | tuitor#79 |
| INGEST-08 | Links inside Moodle texts | data-ingest | M2 | S | INGEST-03 | done | tuitor#81 |
| INGEST-09 | Student copies and hidden files survive a sync | data-ingest | M2 | S | INGEST-07 | in-progress | Claude · tuitor#90: правка після ревʼю |
| DATA-01 | External data: World Bank, FRED, NBU, Wikimedia | data-ingest | M2 | M | STORE-01 | done | tuitor#46 |
| DATA-02 | External data follow-ups | data-ingest | M2 | S | DATA-01 | done | tuitor#52 |
| DATA-03 | Cache rows and licence words | data-ingest | M2 | S | DATA-02 | done | tuitor#59 |
| LESSON-02 | Full default template runner | learning-engine | M2 | M | LESSON-01, AGENT-05 | in-progress | Claude · tuitor#87: повтор після обриву, правка після ревʼю |
| UI-44 | Next button in the lesson | ui-pet | M2 | S | UI-35, UI-36, CONTRACT-25 | done | tuitor#89 |
| SHELL-33 | Move the lesson forward | architect | M2 | S | LESSON-02, UI-44 | in-progress | Claude · task/SHELL-33-lesson-next · sh33git · чекає мерджу #83, #87, #89 |
| AGENT-12 | Skip a stage tool | agent-bridge | M2 | S | LESSON-02, SHELL-33 | todo |  |
| LESSON-03 | Hint ladder | learning-engine | M2 | S | LESSON-02, SHELL-09, CONTRACT-13 | todo |  |
| LESSON-04 | Lesson summary & save | learning-engine | M2 | S | LESSON-02, SHELL-27 | todo |  |
| UI-03 | Lesson screen | ui-pet | M2 | M | UI-15, UI-20, LESSON-02, LESSON-03, AGENT-08, CONTRACT-10, BOARD-15, SHELL-12, UI-21, UI-22 | todo |  |
| UI-04 | Home screen | ui-pet | M2 | M | UI-15, UI-20, INGEST-03, SHELL-10, UI-21, UI-22 | review | Claude · tuitor#86 |
| UI-05 | Settings + Moodle relogin + sync | ui-pet | M2 | M | UI-15, UI-20, SHELL-04, SHELL-17, UI-21, CONTRACT-19, LESSON-12 | todo |  |
| UI-06 | Materials & lesson history | ui-pet | M2 | M | UI-16, STORE-02, LESSON-04 | todo |  |
| UI-15 | App shell and navigation | ui-pet | M2 | M | UI-14 | done | tuitor#33 |
| UI-20 | Design foundation | ui-pet | M2 | M | UI-15 | done | tuitor#39 |
| UI-21 | Interface in Ukrainian and English | ui-pet | M2 | M | UI-20, CONTRACT-15 | done | tuitor#56 |
| UI-22 | Landscape and course cards | ui-pet | M2 | M | UI-20, CONTRACT-17 | done | tuitor#65 |
| UI-23 | Experience bar and rules | ui-pet | M2 | S | UI-22, LEARN-08 | todo |  |
| UI-16 | Course page | ui-pet | M2 | S | UI-04, SHELL-16 | todo |  |
| UI-17 | New course wizard | ui-pet | M2 | M | UI-04, SHELL-10, CONTRACT-14, INGEST-03, INGEST-04, INGEST-06 | todo |  |
| UI-18 | Sources tab and new materials | ui-pet | M2 | M | UI-16, SHELL-10, INGEST-05, INGEST-06 | todo |  |
| UI-19 | Tutor chat on home and course pages | ui-pet | M2 | S | UI-04, SHELL-11 | todo |  |
| QA-03 | M2 e2e + fixtures | qa | M2 | M | AGENT-06, AGENT-08, LESSON-04, INGEST-05, UI-03, UI-05, UI-06, UI-17, UI-18, UI-19, BOARD-16, LESSON-10, LESSON-11, QA-07, UI-36, UI-37, AGENT-11, UI-39, BOARD-29, SHELL-25, BOARD-18, BOARD-19, SHELL-15 | todo |  |
| UI-24 | Design: answers without a pen | ui-pet | M2 | M | UI-22 | done | макети погоджено 2026-12-29 |
| UI-34 | Hotkeys from the config | ui-pet | M2 | S | SHELL-04, UI-22 | done | tuitor#84 |
| UI-39 | Quiet tool activity in chat | ui-pet | M2 | S | UI-22 | done | tuitor#72 |
| UI-40 | Past boards look | ui-pet | M2 | S | UI-22, CONTRACT-21 | done | tuitor#76 |
| UI-41 | Board errors reach the tutor | ui-pet | M2 | S | BOARD-11 | todo |  |
| BOARD-26 | Undo from outside | board-engine | M2 | S | SHELL-04, BOARD-20 | todo |  |
| SHELL-22 | Board diagnostics and text scale | architect | M1 | S | BOARD-20, SHELL-14 | done | tuitor#63, tuitor#66 |
| BOARD-27 | Remaining tool resets | board-engine | M2 | S | BOARD-20 | done | tuitor#88 |
| BOARD-29 | Verdict does not cover the next step | board-engine | M2 | S | BOARD-11 | done | tuitor#74 |
| BOARD-30 | Curve names in the lesson language | board-engine | M2 | S | BOARD-29 | review | Claude · tuitor#91 |
| BOARD-31 | Tutor drawing does not cut a stroke | board-engine | M2 | S | BOARD-29 | done | tuitor#80 |
| BOARD-32 | Mermaid edge cases | board-engine | M2 | S | BOARD-11 | todo |  |
| BOARD-33 | Arrows inside groups and frames | board-engine | M2 | S | BOARD-27 | in-progress | Claude · агент дошки |
| CONTRACT-22 | Input mode and new hotkeys | architect | M2 | S | SHELL-04 | todo |  |
| CONTRACT-23 | Answer forms | architect | M2 | M | CONTRACT-17 | todo |  |
| LESSON-13 | Typed formulas | learning-engine | M2 | S | CONTRACT-23 | todo |  |
| LESSON-14 | Dialogue form | learning-engine | M2 | S | LESSON-10 | todo |  |
| AGENT-10 | Answer forms in MCP tools | agent-bridge | M2 | S | CONTRACT-23 | todo |  |
| SHELL-19 | Check typed answers | architect | M2 | M | CONTRACT-23, LESSON-13, AGENT-10 | todo |  |
| SHELL-20 | «Не згоден» with any verdict | architect | M2 | S | SHELL-19 | todo |  |
| CONTRACT-25 | Student control of the lesson | architect | M2 | S | CONTRACT-13, CONTRACT-21 | done | tuitor#71 |
| LESSON-15 | Student-led lesson flow | learning-engine | M2 | M | LESSON-02, LESSON-03, CONTRACT-25 | todo |  |
| SHELL-23 | Lesson control in main | architect | M2 | M | LESSON-15 | todo |  |
| SHELL-24 | Resume an interrupted lesson | architect | M2 | M | CONTRACT-25, SHELL-27, LESSON-04 | todo |  |
| BOARD-28 | Corrected step | board-engine | M2 | S | CONTRACT-25 | todo |  |
| AGENT-11 | Correct a step tool | agent-bridge | M2 | S | BOARD-28, AGENT-06 | todo |  |
| UI-35 | Design: lesson start and control | ui-pet | M2 | S | UI-22 | done | макети погоджено 2026-12-29 |
| UI-36 | Lesson topic at start | ui-pet | M2 | S | UI-35 | done | tuitor#78 |
| UI-37 | Lesson control | ui-pet | M2 | M | UI-35, UI-03, SHELL-20, SHELL-23, SHELL-24 | todo |  |
| UI-25 | Answer sheet | ui-pet | M2 | M | UI-24, CONTRACT-23 | todo |  |
| UI-26 | Formula lines | ui-pet | M2 | M | UI-25, LESSON-13 | todo |  |
| UI-27 | Centre follows the task | ui-pet | M2 | M | UI-25, UI-03 | todo |  |
| UI-28 | Wide conversation | ui-pet | M2 | S | UI-27, LESSON-14 | todo |  |
| BOARD-21 | Input switch and touchpad help | board-engine | M2 | M | CONTRACT-22, UI-24, BOARD-20 | todo |  |
| UI-29 | First-run input choice | ui-pet | M2 | S | UI-24, CONTRACT-22 | todo |  |
| SHELL-21 | Hotkeys on every layout | architect | M2 | S | CONTRACT-22, UI-34, BOARD-26 | todo |  |
| UI-30 | Keys settings and list | ui-pet | M2 | S | UI-24, UI-05, SHELL-21 | todo |  |
| QA-07 | Lessons from the keyboard | qa | M2 | S | SHELL-20, SHELL-21, UI-26, UI-27, UI-28, UI-29, UI-30, BOARD-21, LESSON-10 | todo |  |
| LEARN-01 | Concept graph core | learning-engine | M3 | S | CONTRACT-05, STORE-01 | done | tuitor#45 |
| LEARN-02 | Build concept graph (explicit action) | learning-engine | M3 | M | LEARN-01, AGENT-09, STORE-02 | todo |  |
| PLAN-01 | Course plan storage & ops | learning-engine | M3 | S | CONTRACT-05, STORE-01 | done | tuitor#50 |
| PLAN-02 | Generate course plan | learning-engine | M3 | M | PLAN-01, LEARN-02, INGEST-04, AGENT-09 | todo |  |
| PLAN-03 | Update plan after sync | learning-engine | M3 | M | PLAN-02, INGEST-03 | todo |  |
| AGENT-09 | Learning MCP tools | agent-bridge | M3 | S | AGENT-03, LEARN-01, PLAN-01 | todo |  |
| LEARN-03 | Understanding score | learning-engine | M3 | S | LEARN-01, LESSON-03 | todo |  |
| LEARN-04 | FSRS memory | learning-engine | M3 | S | LEARN-01 | done | tuitor#68 |
| LEARN-05 | Misconceptions + propagation | learning-engine | M3 | M | LEARN-03 | todo |  |
| LEARN-06 | Concept states, events, manual control | learning-engine | M3 | S | LEARN-03, LEARN-04 | todo |  |
| LEARN-07 | Experience scale | learning-engine | M3 | S | LEARN-03, LEARN-08 | todo |  |
| LEARN-08 | Experience for lessons | learning-engine | M2 | S | CONTRACT-18, LESSON-04 | todo |  |
| LESSON-05 | Recap stage | learning-engine | M3 | S | LEARN-06, LESSON-02, PLAN-01 | todo |  |
| LESSON-06 | Exam prep mode | learning-engine | M3 | M | LESSON-05, LEARN-05, INGEST-04 | todo |  |
| REVIEW-01 | Daily session scheduler | learning-engine | M3 | M | LEARN-06, AGENT-09 | todo |  |
| REVIEW-02 | Code-checked formats | learning-engine | M3 | M | REVIEW-01, CHECK-01, BOARD-05 | todo |  |
| REVIEW-03 | Model-checked formats | learning-engine | M3 | S | REVIEW-01, SHELL-09 | todo |  |
| UI-07 | Course map | ui-pet | M3 | M | LEARN-06, UI-01 | todo |  |
| UI-08 | Course plan view & edit | ui-pet | M3 | M | PLAN-01, PLAN-03, UI-01 | todo |  |
| UI-09 | Daily review screen | ui-pet | M3 | S | REVIEW-02, REVIEW-03, UI-04 | todo |  |
| QA-04 | M3 e2e + learning simulation | qa | M3 | M | PLAN-03, LESSON-06, REVIEW-03, UI-08, UI-09, LESSON-16, UI-38 | todo |  |
| UI-31 | Design: graph builder, source, pen test | ui-pet | M3 | M | UI-24 | todo |  |
| CONTRACT-24 | Graph, source, diagram and pen settings | architect | M3 | M | CONTRACT-23 | todo |  |
| LESSON-16 | Matrices and code answers | learning-engine | M3 | M | CONTRACT-24, LESSON-13 | todo |  |
| UI-38 | Code sheet | ui-pet | M3 | S | CONTRACT-24, UI-27 | todo |  |
| BOARD-22 | Graph builder | board-engine | M3 | M | UI-31, CONTRACT-24 | todo |  |
| BOARD-23 | Graph builder: keyboard and own curve | board-engine | M3 | S | BOARD-22 | todo |  |
| CHECK-02 | Check a built graph | learning-engine | M3 | M | CONTRACT-24 | todo |  |
| UI-32 | Source next to the sheet | ui-pet | M3 | M | UI-31, UI-27, CONTRACT-24 | todo |  |
| BOARD-24 | Diagram from blocks | board-engine | M3 | M | UI-31, CONTRACT-24, BOARD-11 | todo |  |
| BOARD-25 | Pen feel | board-engine | M3 | M | CONTRACT-24, BOARD-20 | todo |  |
| UI-33 | Pen settings with a test strip | ui-pet | M3 | S | UI-31, UI-05, BOARD-25 | todo |  |
| PET-01 | Pet character & sprites | ui-pet | M4 | M | UI-01 | done | tuitor#12 |
| PET-02 | Pet runtime, growth & mood | ui-pet | M4 | M | PET-01, SHELL-02, LEARN-06, LEARN-07 | todo |  |
| PET-03 | Pet voice and character settings | ui-pet | M4 | M | PET-02, LESSON-12, UI-05 | todo |  |
| CONTRACT-20 | Pet pack format | architect | M4 | S | CONTRACT-19 | todo |  |
| PET-04 | Own pet pack | ui-pet | M4 | M | PET-03, CONTRACT-20 | todo |  |
| UI-10 | Design polish iterations | ui-pet | M4 | M | UI-03, UI-07, UI-08, PET-02 | todo |  |
| QA-05 | Cross-OS builds & pen checklist | qa | M4 | M | SHELL-01, UI-10 | todo |  |
| QA-06 | E2E pinned to one interface language | qa | M2 | S | CONTRACT-15 | done | tuitor#58 |
| SHELL-28 | Voice probe | architect | M4 | S | UI-25, UI-28 | blocked | п.46: відкладено людиною до M4 |
| CONTRACT-26 | Voice contracts | architect | M4 | S | SHELL-28 | todo |  |
| SHELL-29 | Local speech recognition in main | architect | M4 | M | CONTRACT-26 | todo |  |
| UI-43 | Dictate button | ui-pet | M4 | S | SHELL-29 | todo |  |
| SHELL-30 | Package for Linux | architect | M4 | M | SHELL-03 | blocked | п.46: відкладено людиною до M4 |
| STORE-03 | Backup before migration | data-ingest | M4 | S | STORE-01 | blocked | п.46: відкладено людиною до M4 |
| SHELL-31 | Update from the app | architect | M4 | M | SHELL-30, STORE-03, SHELL-27, UI-05 | todo |  |
