// First-run page: create a Spotify app, copy the redirect URI, paste Client ID.

import { beginLogin, getClientId, setClientId, isValidClientId, redirectUri } from '../auth.js';

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

export function showOnboarding(errorMessage = '') {
  const root = document.getElementById('onboarding');
  const uri = redirectUri();
  root.innerHTML = `
    <div class="ob-record" aria-hidden="true"></div>
    <div class="ob-card glass" role="dialog" aria-labelledby="obTitle">
      <h1 id="obTitle">아날로그 라운지</h1>
      <p class="ob-lead">Spotify에서 재생 중인 음악을 턴테이블 위에 올려 드릴게요. 처음 한 번만 준비하면 돼요.</p>
      <ol class="ob-steps">
        <li><a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener noreferrer">developer.spotify.com/dashboard</a>에서 앱을 하나 만들어 주세요.</li>
        <li>Redirect URI에 아래 주소를 그대로 넣어 주세요.
          <div class="ob-copy"><code id="obUri"></code><button type="button" id="obCopy">복사</button></div>
        </li>
        <li>사용할 API로 Web API를 체크하고 저장해 주세요.</li>
        <li>앱을 만든 본인 계정은 바로 쓸 수 있어요. 다른 계정은 앱 설정의 User Management에 추가해 주세요 (최대 5명).</li>
        <li>앱 설정에 있는 Client ID를 붙여 넣어 주세요.
          <input id="obClient" type="text" autocomplete="off" spellcheck="false" placeholder="32자리 Client ID" />
        </li>
      </ol>
      <p class="ob-error" id="obError" role="alert"></p>
      <button type="button" class="ob-login" id="obLogin" disabled>Spotify로 로그인</button>
      <p class="ob-foot">재생 제어에는 Spotify Premium이 필요해요.<br /><a href="/?demo=1">로그인 없이 데모로 둘러보기</a></p>
    </div>`;
  root.querySelector('#obUri').textContent = uri;
  const input = root.querySelector('#obClient');
  const btn = root.querySelector('#obLogin');
  const err = root.querySelector('#obError');
  err.textContent = errorMessage;
  input.value = getClientId();
  const validate = () => {
    btn.disabled = !isValidClientId(input.value);
  };
  validate();
  input.addEventListener('input', () => {
    err.textContent = '';
    validate();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !btn.disabled) btn.click();
  });
  root.querySelector('#obCopy').addEventListener('click', async (e) => {
    const ok = await copyText(uri);
    e.target.textContent = ok ? '복사됨' : '복사 실패';
    setTimeout(() => {
      e.target.textContent = '복사';
    }, 1600);
  });
  btn.addEventListener('click', async () => {
    if (!isValidClientId(input.value)) {
      err.textContent = 'Client ID는 32자리 영문/숫자예요.';
      return;
    }
    setClientId(input.value);
    btn.disabled = true;
    btn.textContent = 'Spotify로 이동 중…';
    try {
      await beginLogin();
    } catch (e2) {
      err.textContent = `로그인을 시작하지 못했어요: ${e2.message}`;
      btn.disabled = false;
      btn.textContent = 'Spotify로 로그인';
    }
  });
  root.classList.remove('hidden');
  document.body.classList.add('onboarding-open');
  if (!input.value) input.focus();
}
