// Reading a real controller and sending a pulse both require an explicit
// action. Only capabilities and test results go into the report.
const gamepads = {note:'Not scanned', controllers:[]};

function gamepadAPI() {
  const pad = window.Gamepad && Gamepad.prototype;
  const actuator = window.GamepadHapticActuator && GamepadHapticActuator.prototype;
  const canRead = typeof navigator.getGamepads === 'function';
  const checks = [
    capability('getGamepads',canRead),
    capability('gamepadconnected','ongamepadconnected' in window),
    capability('gamepaddisconnected','ongamepaddisconnected' in window),
    capability('vibrationActuator',pad && 'vibrationActuator' in pad),
    capability('hapticActuators',pad && 'hapticActuators' in pad),
    capability('effects',actuator && 'effects' in actuator),
    capability('playEffect',actuator && typeof actuator.playEffect === 'function'),
    capability('reset',actuator && typeof actuator.reset === 'function'),
    capability('pulse',actuator && typeof actuator.pulse === 'function')
  ];
  return [canRead ? 'pass' : 'fail',canRead ? 'Methods · getGamepads' : 'Missing getGamepads',checks];
}

function findActuator(pad) {
  return pad.vibrationActuator || (pad.hapticActuators && pad.hapticActuators[0]);
}

function controllerPanel(pad) {
  const actuator = findActuator(pad);
  const effects = actuator && actuator.effects ? Array.from(actuator.effects) : null;
  const playable = actuator && typeof actuator.playEffect === 'function';
  const report = {slot:pad.index, buttons:pad.buttons.length, axes:pad.axes.length,
    effects, playEffect:!!playable, motors:{}};
  gamepads.controllers.push(report);
  const panel = element('div','controller');
  const title = 'Controller ' + (pad.index + 1);
  panel.appendChild(element('h4','',title + ' · ' + report.buttons + ' buttons · ' + report.axes + ' axes'));
  const info = element('p','fine');
  info.setAttribute('role','status');
  panel.appendChild(info);
  if (!playable) {
    info.textContent = actuator ? 'This actuator has no playEffect method.' : 'No vibration actuator reported.';
    return panel;
  }
  info.textContent = effects ? 'Advertised effects · ' + (effects.join(', ') || 'None') :
    'No effect list reported. Try each motor manually.';
  const buttons = [];
  let disconnected = false;
  function busy(running) {
    for (const button of buttons) button.disabled = running || disconnected;
  }
  for (const [label,key,effect] of [
    ['Strong motor','strongMagnitude','dual-rumble'],
    ['Weak motor','weakMagnitude','dual-rumble'],
    ['Left trigger','leftTrigger','trigger-rumble'],
    ['Right trigger','rightTrigger','trigger-rumble']
  ]) {
    const row = element('div','motor');
    const button = element('button','',label);
    button.setAttribute('data-motor',key);
    button.setAttribute('aria-label',title + ' · Test ' + label.toLowerCase());
    const status = element('span','fine');
    status.setAttribute('role','status');
    row.append(button,status);
    panel.appendChild(row);
    const available = !effects || effects.includes(effect);
    button.disabled = !available;
    const motor = {effect,result:available ? 'untested' : 'unavailable'};
    report.motors[key] = motor;
    if (!available) {
      status.textContent = effect + ' unavailable';
      continue;
    }
    buttons.push(button);
    status.textContent = effect + ' · Ready';
    const review = element('select','');
    review.setAttribute('aria-label',title + ' · Did you feel the ' + label.toLowerCase() + '?');
    for (const [value,text] of [['','Did you feel it?'],['pass','Felt it'],['fail','No vibration']]) {
      const option = element('option','',text);
      option.value = value;
      review.appendChild(option);
    }
    review.hidden = true;
    review.onchange = () => {
      if (review.value) motor.review = review.value;
      else delete motor.review;
    };
    row.appendChild(review);
    button.onclick = async () => {
      let timer;
      try {
        // Slots are sparse and can be reused after disconnection.
        const current = navigator.getGamepads()[pad.index];
        if (!current || !current.connected || current.id !== pad.id) {
          disconnected = true;
          info.textContent = 'Controller disconnected or replaced. Scan again.';
          return;
        }
        busy(true);
        review.hidden = true;
        review.value = '';
        delete motor.review;
        motor.result = 'pending';
        status.textContent = 'Sending pulse…';
        const params = {duration:250, strongMagnitude:0, weakMagnitude:0, leftTrigger:0, rightTrigger:0};
        params[key] = 0.6;
        const timeout = new Promise(resolve => { timer = setTimeout(() => resolve('timed out'),2000); });
        const result = await Promise.race([findActuator(current).playEffect(effect,params),timeout]);
        motor.result = result || 'unknown';
        review.hidden = result !== 'complete';
        status.textContent = result === 'complete' ? 'Command completed' : 'Command ' + motor.result;
      } catch (error) {
        motor.result = error.name || 'Rejected';
        status.textContent = 'Could not play · ' + motor.result;
      } finally {
        clearTimeout(timer);
        busy(false);
      }
    };
  }
  return panel;
}

function scanGamepads() {
  const list = byId('controllers');
  list.textContent = '';
  gamepads.controllers = [];
  try {
    if (!navigator.getGamepads) {
      gamepads.note = 'This browser has no getGamepads method.';
    } else {
      for (const pad of navigator.getGamepads()) {
        if (pad && pad.connected) list.appendChild(controllerPanel(pad));
      }
      const count = gamepads.controllers.length;
      gamepads.note = count ? 'Connected controllers · ' + count :
        'No controller visible. Press a button on the controller with this tab in focus and scan again.';
    }
  } catch (error) {
    gamepads.note = 'Controller check blocked · ' + error.name;
  }
  byId('pad-status').textContent = gamepads.note;
}
