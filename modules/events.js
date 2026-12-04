
import overload            from 'fn/overload.js';
import remove              from 'fn/remove.js';
import Stream              from 'fn/stream/stream.js';
import ColdStream          from 'fn/stream/cold-stream.js';
import { MIDIInputs }      from './ports.js';
import { toStatus }        from './status.js';
import { toNoteNumber }    from './note.js';
import { toControlNumber } from './control.js';
import { normalise }       from './message.js';
import { log }             from './log.js';


const create = Object.create;

// Channel message types registered when a selector specifies only `channel`
const CHANNEL_TYPES   = ['note', 'control', 'pitch', 'polytouch', 'channeltouch', 'program'];
const scratchSelector = { channel: 0, type: '' };
const omniSelector    = { channel: 0, type: '', name: undefined, value: undefined };

function isEmpty(object) {
    for (const _ in object) return false;
    return true;
}


function listen(port) {
    // Skip ports already wired to the singleton router
    if (port.onmidimessage === fire) return;
    port.onmidimessage = fire;
    port.onstatechange = onPortStateChange;
}

function onPortStateChange(e) {
    const port = e.port || e.target;
    if (port && port.state !== 'connected') unlisten(port);
}

function unlisten(port) {
    // Only clear handlers owned by this router
    if (port.onmidimessage === fire) port.onmidimessage = null;
    if (port.onstatechange === onPortStateChange) port.onstatechange = null;
}

function listenToPort(port) {
    if (globalThis.DEBUG) log('listening to input', port.name);
    if (port.state === 'disconnected') unlisten(port);
    else listen(port);
}


// Incoming message routing trie keyed by port id (or '' for omni port)

const ports = create(null);

export function fire(e) {
    // Normalise noteon velocity 0 to noteoff
    normalise(e.data);

    // Fire port-specific listeners when port id is present
    const portId = e.target && e.target.id;
    if (portId) {
        const portRoot = ports[portId];
        if (portRoot) fireRoute(portRoot, e);
    }

    // Fire omni-port listeners
    const allRoot = ports[''];
    if (allRoot) fireRoute(allRoot, e);
}

/**
trigger(port, data, timeStamp = performance.now())
Dispatches a synthetic MIDI message event through the singleton router.
**/
export function trigger(port, data, timeStamp = performance.now()) {
    fire({ target: port || undefined, data, timeStamp });
}

function dispatch(list, e) {
    let n = 0;
    while (n < list.length) {
        const stream = list[n];
        Stream.push(stream, e);
        // Only advance when stream was not removed mid-dispatch
        if (list[n] === stream) n++;
    }
}

// Unrolled 3-level MIDI byte trie dispatch (status -> data1 -> data2, most specific first)
function fireRoute(root, e) {
    const data = e.data;
    const t1   = root[data[0]];

    if (t1) {
        const b1 = data[1];
        if (b1 !== undefined) {
            const t2 = t1[b1];
            if (t2) {
                const b2 = data[2];
                if (b2 !== undefined) {
                    // Depth 3: exact 3-byte match (leaf array)
                    const t3 = t2[b2];
                    if (t3) dispatch(t3, e);
                }
                // Depth 2: [status, data1] prefix match
                if (t2.all) dispatch(t2.all, e);
            }
        }
        // Depth 1: [status] prefix match
        if (t1.all) dispatch(t1.all, e);
    }

    // Depth 0: omni match for all messages on this port root
    if (root.all) dispatch(root.all, e);
}

function setRoute(query, root, stream) {
    const b0 = query[0];
    if (b0 === undefined) {
        (root.all || (root.all = [])).push(stream);
        return;
    }

    const t1 = root[b0] || (root[b0] = create(null));
    const b1 = query[1];
    if (b1 === undefined) {
        (t1.all || (t1.all = [])).push(stream);
        return;
    }

    const t2 = t1[b1] || (t1[b1] = create(null));
    const b2 = query[2];
    if (b2 === undefined) {
        (t2.all || (t2.all = [])).push(stream);
        return;
    }

    // Depth 3 stores the subscriber list directly as a leaf array
    (t2[b2] || (t2[b2] = [])).push(stream);
}

function removeRoute(query, root, stream) {
    const b0 = query[0];
    if (b0 === undefined) {
        if (!root.all) return;
        remove(root.all, stream);
        if (!root.all.length) delete root.all;
        return;
    }

    const t1 = root[b0];
    if (!t1) return;

    const b1 = query[1];
    if (b1 === undefined) {
        if (!t1.all) return;
        remove(t1.all, stream);
        if (!t1.all.length) delete t1.all;
        if (isEmpty(t1)) delete root[b0];
        return;
    }

    const t2 = t1[b1];
    if (!t2) return;

    const b2 = query[2];
    if (b2 === undefined) {
        if (!t2.all) return;
        remove(t2.all, stream);
        if (!t2.all.length) delete t2.all;
    }
    else {
        const t3 = t2[b2];
        if (!t3) return;
        remove(t3, stream);
        if (!t3.length) delete t2[b2];
    }

    // Prune emptied ancestor branches so stopped routes leave zero dead nodes
    if (isEmpty(t2)) delete t1[b1];
    if (isEmpty(t1)) delete root[b0];
}


// Queries

const query = {};

function toNoteQuery(selector) {
    query[0] = toStatus(selector.channel, selector.type);
    query[1] = typeof selector.name === 'string' ?
        toNoteNumber(selector.name) :
        selector.name ;
    query[2] = selector.value;
    return query;
}

function toControlQuery(selector) {
    query[0] = toStatus(selector.channel, selector.type);
    query[1] = typeof selector.name === 'string' ?
        toControlNumber(selector.name) :
        selector.name ;
    query[2] = selector.value;
    return query;
}

function toQuery(selector) {
    query[0] = toStatus(selector.channel, selector.type);
    query[1] = selector.name;
    query[2] = selector.value;
    return query;
}

function toSelectorType(selector) {
    // Loose duck type checking for index 0, so that we may accept
    // objects as array selectors
    return typeof selector[0] === 'number' ? 'array' :
        selector.channel ? selector.type :
        selector.type ? 'omni' :
        'array' ;
}

const setSelectorRoute = overload(toSelectorType, {
    'array': function(selector, root, stream) {
        // Use selector as query
        setRoute(selector, root, stream);
    },

    'omni': function(selector, root, stream) {
        // Fan out type selector across all 16 channels without mutating selector
        omniSelector.type  = selector.type;
        omniSelector.name  = selector.name;
        omniSelector.value = selector.value;
        for (let channel = 1; channel <= 16; channel++) {
            omniSelector.channel = channel;
            setSelectorRoute(omniSelector, root, stream);
        }
    },

    'note': function(selector, root, stream) {
        const q = toNoteQuery(selector);

        q[0] = toStatus(selector.channel, 'noteon');
        setRoute(q, root, stream);

        q[0] = toStatus(selector.channel, 'noteoff');
        setRoute(q, root, stream);
    },

    'noteon': function(selector, root, stream) {
        setRoute(toNoteQuery(selector), root, stream);
    },

    'noteoff': function(selector, root, stream) {
        setRoute(toNoteQuery(selector), root, stream);
    },

    'polytouch': function(selector, root, stream) {
        setRoute(toNoteQuery(selector), root, stream);
    },

    'control': function(selector, root, stream) {
        setRoute(toControlQuery(selector), root, stream);
    },

    'undefined': function(selector, root, stream) {
        // Listen to every message type on the given channel without mutating selector
        scratchSelector.channel = selector.channel;
        for (let i = 0; i < CHANNEL_TYPES.length; i++) {
            scratchSelector.type = CHANNEL_TYPES[i];
            setSelectorRoute(scratchSelector, root, stream);
        }
    },

    default: function(selector, root, stream) {
        setRoute(toQuery(selector), root, stream);
    }
});

const removeSelectorRoute = overload(toSelectorType, {
    'array': function(selector, root, stream) {
        removeRoute(selector, root, stream);
    },

    'omni': function(selector, root, stream) {
        // Unregister type selector across all 16 channels without mutating selector
        omniSelector.type  = selector.type;
        omniSelector.name  = selector.name;
        omniSelector.value = selector.value;
        for (let channel = 1; channel <= 16; channel++) {
            omniSelector.channel = channel;
            removeSelectorRoute(omniSelector, root, stream);
        }
    },

    'note': function(selector, root, stream) {
        const q = toNoteQuery(selector);

        q[0] = toStatus(selector.channel, 'noteon');
        removeRoute(q, root, stream);

        q[0] = toStatus(selector.channel, 'noteoff');
        removeRoute(q, root, stream);
    },

    'noteon': function(selector, root, stream) {
        removeRoute(toNoteQuery(selector), root, stream);
    },

    'noteoff': function(selector, root, stream) {
        removeRoute(toNoteQuery(selector), root, stream);
    },

    'polytouch': function(selector, root, stream) {
        removeRoute(toNoteQuery(selector), root, stream);
    },

    'control': function(selector, root, stream) {
        removeRoute(toControlQuery(selector), root, stream);
    },

    'undefined': function(selector, root, stream) {
        // Remove stream from every message type on this channel without mutating selector
        scratchSelector.channel = selector.channel;
        for (let i = 0; i < CHANNEL_TYPES.length; i++) {
            scratchSelector.type = CHANNEL_TYPES[i];
            removeSelectorRoute(scratchSelector, root, stream);
        }
    },

    default: function(selector, root, stream) {
        removeRoute(toQuery(selector), root, stream);
    }
});


/**
MIDIEvents(selector)

Registers a `ColdStream` for incoming MIDI events matching `selector`. A
selector is either an array (or array-like) MIDI prefix `[status, data1, data2]`
or an object `{ port, channel, type, name, value }`.
**/

let inputs;

export class MIDIEvents extends ColdStream {
    #started = false;

    constructor(selector = {}) {
        super();
        this.selector = selector;
    }

    start() {
        if (this.#started || this.status === 'done') return this;
        this.#started = true;

        const selector = this.selector;
        const id       = selector.port || '';
        const root     = ports[id] || (ports[id] = create(null));

        // Register stream in singleton routing trie
        setSelectorRoute(selector, root, this);

        // Start singleton WebMIDI input port listener once
        if (!inputs) {
            inputs = new MIDIInputs();
            inputs.each(listenToPort);
        }

        return super.start();
    }

    [Stream.$stop]() {
        if (this.status === 'done') return this;

        const selector = this.selector;
        const id       = selector.port || '';
        const root     = ports[id];
        if (root) {
            removeSelectorRoute(selector, root, this);
            // Prune port root once its last route is removed
            if (isEmpty(root)) delete ports[id];
        }

        return super[Stream.$stop]();
    }
}

export default function MIDI(selector) {
    return new MIDIEvents(selector);
}
