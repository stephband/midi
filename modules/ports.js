
import remove     from 'fn/remove.js';
import Stream     from 'fn/stream/stream.js';
import ColdStream from 'fn/stream/cold-stream.js';
import { log }    from './log.js';


// Active ColdStream subscribers for input and output port discovery
const inputStreams  = [];
const outputStreams = [];

/**
inputPorts
Shared live registry of connected `MIDIInput` ports keyed by `port.id`.
**/
export const inputPorts = {};

/**
outputPorts
Shared live registry of connected `MIDIOutput` ports keyed by `port.id`.
**/
export const outputPorts = {};

let promise;


function dispatch(streams, port) {
    let n = 0;
    while (n < streams.length) {
        const stream = streams[n];
        Stream.push(stream, port);
        // Only advance when stream was not removed mid-push
        if (streams[n] === stream) n++;
    }
}

function connectPort(port) {
    if (!port || !port.id) return;

    const isInput  = port.type === 'input';
    const isOutput = port.type === 'output';
    if (!isInput && !isOutput) return;

    const registry = isInput ? inputPorts : outputPorts;
    // Ignore duplicate statechange fired when port.connection flips to 'open'
    if (registry[port.id] === port) return;

    registry[port.id] = port;
    dispatch(isInput ? inputStreams : outputStreams, port);
}

function disconnectPort(port) {
    if (!port || !port.id) return;

    const registry = port.type === 'input' ? inputPorts :
        port.type === 'output' ? outputPorts :
        null ;
    if (!registry || registry[port.id] !== port) return;

    delete registry[port.id];
}

function onStateChange(e) {
    const port = e.port || e.target;
    if (!port) return;

    if (globalThis.DEBUG) log('port statechange ' + port.state, port.name);

    if (port.state === 'connected') connectPort(port);
    else disconnectPort(port);
}


/**
request(options)
Requests WebMIDI access once, caches the resulting promise, wires
`midi.onstatechange`, and registers all currently connected ports.
**/
export function request(options) {
    if (promise) return promise;

    // Cache the request so there is only ever one MIDIAccess handle
    return promise = (globalThis.navigator && typeof navigator.requestMIDIAccess === 'function') ?
        navigator
        .requestMIDIAccess(options)
        .then((midi) => {
            if (midi.onstatechange && midi.onstatechange !== onStateChange) {
                // Chrome does not fire midi.addEventListener('statechange'),
                // so guard against clobbering another onstatechange handler
                throw new Error('midi.onstatechange may only be assigned once (Chrome bug)');
            }

            midi.onstatechange = onStateChange;

            // Register already-connected inputs and outputs
            for (const [, port] of midi.inputs) {
                if (port.state === 'connected') connectPort(port);
            }
            for (const [, port] of midi.outputs) {
                if (port.state === 'connected') connectPort(port);
            }

            return midi;
        }) :
        Promise.reject('Browser does not support the WebMIDI API.') ;
}

/**
addPort(port)
Registers a `MIDIInput` or `MIDIOutput` port (useful for virtual ports and
tests). Connected ports are added to `inputPorts` / `outputPorts` and pushed
to active `MIDIInputs` / `MIDIOutputs` streams.
**/
export function addPort(port) {
    if (!port) return;
    if (port.state === 'disconnected') disconnectPort(port);
    else connectPort(port);
}

/**
removePort(port)
Removes a port from `inputPorts` / `outputPorts` and notifies its
`onstatechange` handler when present.
**/
export function removePort(port) {
    if (!port) return;
    disconnectPort(port);
    if (typeof port.onstatechange === 'function') {
        port.onstatechange({ port, target: port });
    }
}

/**
getInput(id)
Returns the connected `MIDIInput` port for `id`, or `undefined`.
**/
export function getInput(id) {
    return inputPorts[id];
}

/**
getOutput(id)
Returns the connected `MIDIOutput` port for `id`, or `undefined`.
**/
export function getOutput(id) {
    return outputPorts[id];
}


/**
MIDIInputs()
Cold stream of connected `MIDIInput` ports. Emits all currently connected input
ports on start and any ports connected subsequently.
**/
export class MIDIInputs extends ColdStream {
    #started = false;

    start() {
        if (this.#started || this.status === 'done') return this;
        this.#started = true;

        // Register before emitting so synchronously or asynchronously added ports arrive
        inputStreams.push(this);

        // Push already-connected input ports synchronously
        for (const id in inputPorts) {
            Stream.push(this, inputPorts[id]);
            if (this.status === 'done') return this;
        }

        // Kick off WebMIDI discovery (silently ignored when WebMIDI is unavailable)
        request().catch(() => {});
        return super.start();
    }

    [Stream.$stop]() {
        remove(inputStreams, this);
        return super[Stream.$stop]();
    }
}

/**
MIDIOutputs()
Cold stream of connected `MIDIOutput` ports. Emits all currently connected output
ports on start and any ports connected subsequently.
**/
export class MIDIOutputs extends ColdStream {
    #started = false;

    start() {
        if (this.#started || this.status === 'done') return this;
        this.#started = true;

        // Register before emitting so synchronously or asynchronously added ports arrive
        outputStreams.push(this);

        // Push already-connected output ports synchronously
        for (const id in outputPorts) {
            Stream.push(this, outputPorts[id]);
            if (this.status === 'done') return this;
        }

        // Kick off WebMIDI discovery (silently ignored when WebMIDI is unavailable)
        request().catch(() => {});
        return super.start();
    }

    [Stream.$stop]() {
        remove(outputStreams, this);
        return super[Stream.$stop]();
    }
}
