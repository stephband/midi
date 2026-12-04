const noop = function() {};

const DEBUG = globalThis.DEBUG && globalThis.DEBUG.MIDI !== false;

export const log = DEBUG && globalThis.console ?
    console.log.bind(console, '%cMIDI %c%s', 'color: #d8a012; font-weight: 600;', 'color: #c1a252; font-weight: 300;') :
    noop ;

export const logGroup = DEBUG && globalThis.console ?
    console.groupCollapsed.bind(console, '%cMIDI %c%s', 'color: #d8a012; font-weight: 600;', 'color: #c1a252; font-weight: 300;') :
    noop ;

export const logGroupEnd = DEBUG && globalThis.console ?
    console.groupEnd.bind(console) :
    noop ;
