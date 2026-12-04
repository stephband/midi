
import {
    assertEquals as equals,
    assertStrictEquals as is
} from 'jsr:@std/assert@1';

import Stream from 'fn/stream/stream.js';
import {
    inputPorts,
    outputPorts,
    addPort,
    removePort,
    getInput,
    getOutput,
    MIDIInputs,
    MIDIOutputs
} from './modules/ports.js';
import MIDI, { fire, trigger } from './modules/events.js';
import { createMessage, isControl, isNote, isNoteOn, isNoteOff, isPitch, normalise } from './modules/message.js';
import { toNoteNumber, toNoteName, toNoteOctave } from './modules/note.js';
import { toControlNumber, toControlName } from './modules/control.js';
import { toStatus, toChannel, toType } from './modules/status.js';


function mockPort(id, type = 'input', name = id) {
    return {
        id,
        name,
        type,
        state:         'connected',
        onmidimessage: null,
        onstatechange: null
    };
}


Deno.test('ports.js tracks connected input/output ports, dedupes reconnects, and cleans up on disconnect and [$stop]', () => {
    const in1  = mockPort('kbd-1', 'input');
    const out1 = mockPort('synth-1', 'output');
    const seenIn  = [];
    const seenOut = [];

    // Pre-existing port is emitted synchronously when MIDIInputs starts
    addPort(in1);
    is(getInput('kbd-1'), in1);
    is(inputPorts['kbd-1'], in1);

    const ins  = new MIDIInputs();
    const outs = new MIDIOutputs();
    ins.each((p) => seenIn.push(p.id));
    outs.each((p) => seenOut.push(p.id));

    equals(seenIn, ['kbd-1']);

    // Duplicate addPort (simulating port.connection flipping to 'open') is ignored
    addPort(in1);
    equals(seenIn, ['kbd-1']);

    // Newly connected output port streams immediately
    addPort(out1);
    is(getOutput('synth-1'), out1);
    is(outputPorts['synth-1'], out1);
    equals(seenOut, ['synth-1']);

    // Stop via [Stream.$stop]() detaches from future port announcements
    ins[Stream.$stop]();
    outs[Stream.$stop]();
    is(ins.status, 'done');
    is(outs.status, 'done');

    const in2 = mockPort('kbd-2', 'input');
    addPort(in2);
    equals(seenIn, ['kbd-1']);

    // Removing ports clears registries
    removePort(in1);
    removePort(in2);
    removePort(out1);
    is(getInput('kbd-1'), undefined);
    is(getInput('kbd-2'), undefined);
    is(getOutput('synth-1'), undefined);
});

Deno.test('events.js routes omni, port, channel, note, control, and array selectors without mutating selector', () => {
    const portA = mockPort('port-a', 'input');
    const portB = mockPort('port-b', 'input');
    addPort(portA);
    addPort(portB);

    const omniLog    = [];
    const portALog   = [];
    const ch2Log     = [];
    const portACh1   = [];
    const ctrlLog    = [];
    const arrLog     = [];

    // Register selector variants (keep ch2Selector reference to verify non-mutation)
    const ch2Selector = { channel: 2 };
    const sOmni     = MIDI({});
    const sPortA    = MIDI({ port: 'port-a' });
    const sCh2      = MIDI(ch2Selector);
    const sPortACh1 = MIDI({ port: 'port-a', channel: 1 });
    const sCtrl     = MIDI({ channel: 1, type: 'control', name: 'modulation' });
    const sOmniNote = MIDI({ type: 'note' });
    const sArr      = MIDI([0x90, 60]);
    const omniNoteLog = [];

    sOmni.each((e) => omniLog.push(Array.from(e.data)));
    sPortA.each((e) => portALog.push(Array.from(e.data)));
    sCh2.each((e) => ch2Log.push(Array.from(e.data)));
    sPortACh1.each((e) => portACh1.push(Array.from(e.data)));
    sCtrl.each((e) => ctrlLog.push(Array.from(e.data)));
    sOmniNote.each((e) => omniNoteLog.push(Array.from(e.data)));
    sArr.each((e) => arrLog.push(Array.from(e.data)));

    // Singleton router auto-attached port.onmidimessage to both connected ports
    is(portA.onmidimessage, fire);
    is(portB.onmidimessage, fire);

    // Caller's selector object was not mutated
    is('type' in ch2Selector, false);

    // Fire ch 1 noteon C4 on portA via port.onmidimessage
    portA.onmidimessage({ target: portA, data: Uint8Array.of(0x90, 60, 100), timeStamp: 10 });
    // Fire ch 1 noteon vel 0 on portA -> normalised to noteoff (0x80)
    portA.onmidimessage({ target: portA, data: Uint8Array.of(0x90, 60, 0), timeStamp: 20 });
    // Fire ch 1 CC 1 (modulation) on portA
    portA.onmidimessage({ target: portA, data: Uint8Array.of(0xB0, 1, 64), timeStamp: 30 });
    // Fire ch 2 noteon E4 on portB
    portB.onmidimessage({ target: portB, data: Uint8Array.of(0x91, 64, 90), timeStamp: 40 });

    equals(omniLog, [
        [0x90, 60, 100],
        [0x80, 60, 0],
        [0xB0, 1, 64],
        [0x91, 64, 90]
    ]);
    equals(portALog, [
        [0x90, 60, 100],
        [0x80, 60, 0],
        [0xB0, 1, 64]
    ]);
    equals(ch2Log, [[0x91, 64, 90]]);
    equals(portACh1, [
        [0x90, 60, 100],
        [0x80, 60, 0],
        [0xB0, 1, 64]
    ]);
    equals(ctrlLog, [[0xB0, 1, 64]]);
    equals(omniNoteLog, [
        [0x90, 60, 100],
        [0x80, 60, 0],
        [0x91, 64, 90]
    ]);
    equals(arrLog, [[0x90, 60, 100]]);

    // Stopping via .stop() / [Stream.$stop]() unregisters routes cleanly
    sOmni.stop();
    sPortA.stop();
    sCh2.stop();
    sPortACh1.stop();
    sCtrl.stop();
    sOmniNote.stop();
    sArr.stop();

    trigger(portA, Uint8Array.of(0x90, 60, 127), 50);
    is(omniLog.length, 4);
    is(portALog.length, 3);
    is(ch2Log.length, 1);

    // Disconnecting ports detaches onmidimessage handler
    portA.state = 'disconnected';
    portB.state = 'disconnected';
    removePort(portA);
    removePort(portB);
    is(portA.onmidimessage, null);
    is(portB.onmidimessage, null);
});

Deno.test('events.js preserves sibling dispatch when a listener stops itself mid-dispatch', () => {
    const seen = [];
    const s1   = MIDI({ channel: 3, type: 'noteon' });
    const s2   = MIDI({ channel: 3, type: 'noteon' });

    s1.each(() => {
        seen.push('s1');
        s1[Stream.$stop]();
    });
    s2.each(() => {
        seen.push('s2');
    });

    trigger(null, Uint8Array.of(0x92, 60, 100), 10);
    trigger(null, Uint8Array.of(0x92, 64, 100), 20);
    equals(seen, ['s1', 's2', 's2']);

    s2.stop();
});

Deno.test('events.js handles 1-byte, 2-byte, and exact 3-byte selectors and prunes branches cleanly on stop', () => {
    const seen = [];

    // 1-byte (clock), 2-byte (channel pressure), and exact 3-byte (ch 8 CC 1 = 0)
    const sClock    = MIDI([0xF8]);
    const sPressure = MIDI({ channel: 1, type: 'channeltouch' });
    const sExact3   = MIDI({ channel: 8, type: 'control', name: 'modulation', value: 0 });
    const sPrefix2  = MIDI({ channel: 8, type: 'control', name: 'modulation' });

    sClock.each(() => seen.push('clock'));
    sPressure.each((e) => seen.push('pressure:' + e.data[1]));
    // Both exact 3-byte and 2-byte prefix match [0xB7, 1, 0], most specific first
    sExact3.each(() => { seen.push('exact3'); sExact3.stop(); });
    sPrefix2.each((e) => seen.push('prefix2:' + e.data[2]));

    trigger(null, Uint8Array.of(0xF8), 1);
    trigger(null, Uint8Array.of(0xD0, 99), 2);
    trigger(null, Uint8Array.of(0xB7, 1, 0), 3);
    // Second [0xB7, 1, 0] only hits prefix2 after sExact3 self-stopped and pruned its leaf
    trigger(null, Uint8Array.of(0xB7, 1, 0), 4);
    trigger(null, Uint8Array.of(0xB7, 1, 64), 5);

    equals(seen, ['clock', 'pressure:99', 'exact3', 'prefix2:0', 'prefix2:0', 'prefix2:64']);

    sClock.stop();
    sPressure.stop();
    sPrefix2.stop();

    // After all routes are stopped and pruned, dispatching fires nothing
    trigger(null, Uint8Array.of(0xF8), 6);
    trigger(null, Uint8Array.of(0xD0, 50), 7);
    trigger(null, Uint8Array.of(0xB7, 1, 0), 8);
    is(seen.length, 6);
});

Deno.test('message.js, note.js, control.js, and status.js helpers work cleanly', () => {
    // createMessage passes (channel, name, value) correctly for all message types
    equals(Array.from(createMessage(1, 'noteon', 'C4', 1)),            [144, 60, 127]);
    equals(Array.from(createMessage(1, 'noteoff', 'A4', 1)),           [128, 69, 127]);
    equals(Array.from(createMessage(1, 'control', 'modulation', 1)),   [176, 1, 127]);
    equals(Array.from(createMessage(8, 'pitch', -2, 2)),               [231, 0, 0]);
    equals(Array.from(createMessage(8, 'pitch', 0, 2)),                [231, 0, 64]);
    equals(Array.from(createMessage(8, 'pitch', 2, 2)),                [231, 127, 127]);
    equals(Array.from(createMessage(1, 'program', 24)),                [192, 24, 0]);

    // Predicates and normalise
    is(isControl([176, 1, 0]), true);
    is(isNote([144, 60, 100]), true);
    is(isNoteOn([144, 60, 100]), true);
    is(isNoteOff([144, 60, 0]), true);
    is(isPitch([224, 0, 64]), true);
    equals(normalise([144, 60, 0]), [128, 60, 0]);

    // note.js toNoteOctave handles both numbers and strings (including negative octaves)
    is(toNoteNumber('A4'), 69);
    is(toNoteName(69), 'A4');
    is(toNoteOctave(69), 4);
    is(toNoteOctave('A4'), 4);
    is(toNoteOctave('C-1'), -1);

    // control.js toControlNumber handles CC 0 ('bank') without falling through to NaN
    is(toControlNumber('bank'), 0);
    is(toControlNumber('modulation'), 1);
    is(toControlNumber('98'), 98);
    is(toControlName(0), 'bank');

    // status.js
    is(toStatus(1, 'noteon'), 144);
    is(toChannel(145), 2);
    is(toType(145), 'noteon');
});
