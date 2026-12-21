// Browser build: mounts /userdata on IDBFS and loads it from IndexedDB before main() runs, so the
// game reads its save and settings at boot exactly as on the Deck. web_main.c writes them back
// (FS.syncfs(false)) after every save. Original code for the web build (MIT).
Module.preRun = Module.preRun || [];
Module.preRun.push(function () {
    FS.mkdir('/userdata');
    FS.mount(IDBFS, {}, '/userdata');
    addRunDependency('userdata');
    FS.syncfs(true, function (err) {
        if (err) {
            console.error('could not load the saves from IndexedDB', err);
        }
        removeRunDependency('userdata');
    });
});
