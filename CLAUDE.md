# TCGSHOOT

카드 탄막 대전(가칭): 클래시 로얄식 카드 + 스타 유즈맵 "미사일 피하기" 탄막 회피의 1:1 대전 게임.
현재 **카드 39장 전부 구현**(로컬 2인, 덱 매수 제한 없이 전 카드 덱에 넣고 시작). M3(AI 대전) 구현: 기본은 P2=AI, F2로 로컬 2인 전환. 1단계 목표는 로컬 2인 / AI 대전으로 재미 검증, 이후 온라인 확장.

## 문서 (진실의 원천)

- `DESIGN.md` — 기획서(규칙, 마나, 덱/핸드, 카드 종류, 시간 진행, 조작, 화면, 위험, 미정 목록). 규칙의 기준.
- `cards.csv` — 카드 데이터 원본(id,name,cost,kind,exhaust,zone,desc; 공격 A·스킬 S·함정 T). 코스트는 **초안**이며 프로토타입에서 조정. 엑셀로 열 수 있게 UTF-8 BOM. **수정 후 `node sync-cards.js`** → `Unity/Assets/Resources/cards.csv` 복사 + 웹판 `cards.js` 생성(`node sync-cards.js --check`는 두 파일이 다르면 종료 코드 1). 카드 설계 메모는 `DESIGN.md` 끝.

규칙이 충돌하면 `DESIGN.md`가 우선. 규칙을 바꾸면 `cards.csv`의 영향받는 카드와 `DESIGN.md` 카드 설계 메모도 함께 갱신한다. 카드의 동작(EFFECT)과 함정 발동 조건(`TRAP_ON`/`TrapOn`)은 코드에 있어 CSV로 못 바꾼다 — CSV는 이름·코스트·종류·소멸·장판·설명만.

## 확정 규칙 요약 (구현 시 어기지 말 것)

- 3분, 생명 3개, 피격 시 약 2초 무적. 생명을 먼저 잃은 쪽 패, 시간 종료 시 생명 같으면 무승부
- 맵: 가로 구조, 섬 2개 + 건널 수 없는 간극(탄만 통과). P1 왼쪽 / P2 오른쪽. 이동은 자기 섬 안만. 탄 상한 1000발(풀 재사용)
- 마나: 초기 3, 최대 9, 2초당 1 (1분 이후 1초당 1)
- 덱 12장(중복 불가), 시작 5장 드로, 핸드 최대 7장. 덱이 비면 R(재구성)을 눌러야 드로 진행. 재구성 비용 2→4→6→8→9…
- 함정: 최대 3개 세트, 핸드 미차지, 상대에겐 개수만 공개, 효과로 생긴 탄은 함정 발동 불가(연쇄 금지)
- 무적: 9마나, 4초, 게임당 1회, 소멸. 피격 무적과는 긴 쪽만 적용
- 2:00부터 15초마다 모든 공격 탄 수량 +20%p (3:00까지 +80%)
- 키맵(P1 방향키/1~7 슬롯/8 재구성, P2 WASD/V B N M , . //E 재구성)은 **설정 한 곳에** 모은다. 키패드 숫자는 상단 숫자와 동일 처리, 선택된 슬롯 키를 한 번 더 누르면 발동(별도 발동 키 없음)

## 작업 규칙

- 사용자에게 보이는 응답은 한국어. 문서도 한국어로 작성
- **웹판 재작성(`index.html`+`sim.js`+`cards.js`)**: `sim.js`는 `Sim.cs`의 JS 포팅(규칙을 바꾸면 **Unity와 웹 양쪽** 수정), `index.html`은 2D 캔버스 뷰. 실행: `index.html`을 브라우저로 열기(서버 불필요), 점검: `node test.js`. 효과음·치트창·카드 아이콘은 웹판에 없음
- 스택(M3): Unity C#. 키맵은 `Keys.cs`, 수치는 `Sim.cs`의 `C`, 카드 정의는 `cards.csv`→`Sim.Cards`(효과 `Effect`, 함정 `Trap`/`TrapOn`). 덱은 카드 39장 전부(12장·중복 불가 규칙은 보류). AI는 `Sim.AiInput`(탄 회피 이동 + 0.4~0.9초마다 카드 판단), `vsAI`·F2로 전환
- 코드를 추가하면 이 파일에 스택, 실행/테스트 명령, 폴더 구조를 갱신한다
- 구현 순서는 `ROADMAP.md`(M1 최소 뼈대 → M2 카드 9장 → M3 AI 대전)를 따른다. M1 테스트: 순수 로직은 콘솔 assert, 키 고스팅/손 겹침/가독성은 사람 2명이 실제 키보드로 수동 확인
- 프로토타입 1차 범위: A01·A04·A05·A07·A08·S01·S02·S12·T02 (9장). 패턴 가독성과 키 입력부터 검증
- 알려진 위험(`DESIGN.md` §8): 키 고스팅, 손 겹침, 탄막 가독성, 카드 코스트 미정

## Unity 이식 (`Unity/`, Unity 6000.4.0f1, 기본 렌더 파이프라인, glTFast 6.10.1)

- Unity판이 유일한 구현: `Assets/Scripts/Sim.cs`(순수 로직·카드·함정·AI, 좌표는 픽셀 단위), `SelfTest.cs`(자동 점검), `Keys.cs`(키맵 한 곳), `GameView.cs`(탑다운 3D 뷰+IMGUI HUD)
- 규칙을 바꾸면 `Sim.cs`와 `SelfTest.cs`를 고친다. 3D 변환: 월드 = ((x-640)/40, 0, (315-y)/40)
- 시작 시 `SelfTest.Run()`은 에디터·개발 빌드에서만 실행(`#if UNITY_EDITOR || DEVELOPMENT_BUILD`)
- 에셋: 3D 에셋은 **적용 취소됨**(현재 프리미티브 모양). 기존 glb·텍스처는 `Assets/varco3d/unapplied/`에 보관 — 다시 쓰려면 `Resources/` 아래로 되돌린다(`ASSETS.md` 참고)
- 실행: Unity로 `Unity/` 열기 → `Assets/Scenes/Main.unity` 재생(메뉴 TCGSHOOT > Build Main Scene으로 재생성 가능). 자동 점검(배치): `Unity.exe -batchmode -nographics -projectPath Unity -executeMethod TCG.EditorTools.RunTests -logFile 로그` → 종료 코드 0, 로그에 "selfTest 통과"
- **작업 후엔 항상 커밋 & 푸시** (`origin/main`, https://github.com/mshyuk999-stack/TCGShooter). `Unity/`·`ASSETS.md`는 `.gitignore`로 제외(웹판만 올림)
