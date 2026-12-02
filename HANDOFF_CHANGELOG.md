# HANDOFF_CHANGELOG
- 2026-12-01: `Unity/` 프로젝트 신규(Unity 6000.4.0f1). Sim/SelfTest/Keys/GameView/Editor 스크립트, 씬 Main.unity, glTFast 6.10.1 추가. `ASSETS.md` 신규, `CLAUDE.md` Unity 절 추가. 기존 `index.html` 변경 없음. 롤백: `Unity/` 폴더 삭제.
- 검증: selfTest(배치) PASS. 플레이 모드 렌더·입력·프레임: NOT_RUN. VARCO 에셋 생성: NOT_RUN(사용자 작업).
- 2026-12-01(2): 웹판 추가 구현을 Unity에 반영 — 표시 전용 이펙트(발사·피격·분열·레이저 점화 파티클/링, 연기 꼬리), 피격 플로터 "-♥", 하트 지연 표시, 카드 도트 아이콘, 레이저 흰 코어. 변경: `Sim.cs`(Vfx/Smoke/Pop, 별도 난수로 게임플레이와 분리), `GameView.cs`(QuadBatch 동적 메시, HUD). 다른 세션이 동시에 추가한 `Pops` 중복 정의·플로터 중복 그리기는 제거(화면 흔들림·효과음은 해당 세션 구현을 유지). selfTest PASS(배치), 플레이 모드 시각 확인 NOT_RUN.
- 2026-12-01(3): 저폴리 GLB(Soldier/Missile/Planet)와 Space.png를 Resources로 복사, GameView에 방향·크기 보정·행성 눌러 맞춤·우주 배경 연결. 롤백: Resources/Models/*.glb, Resources/Space.png 삭제(임시 프리미티브로 복귀).
- 2026-12-01(4): 행성을 사각형 섬+달 텍스처(MoonColor.png)로 변경, Resources/Models/Planet.glb 제거.
- 2026-12-01(3): 웹판 `index.html` 삭제, Unity만 유지. `sync-cards.js`는 Unity 복사 + `--check`만. `Sim.cs` 대각선 이동 정규화(+SelfTest), 시작 시 SelfTest는 에디터/개발 빌드에서만. A19는 다른 작업이 구현한 4회·위아래 동시 2발 사용. 문서(CLAUDE.md, DESIGN.md) 갱신. 배치 selfTest는 에디터가 열려 있어 NOT_RUN. 롤백: 웹판은 복구 불가(백업 없음, git 아님).
