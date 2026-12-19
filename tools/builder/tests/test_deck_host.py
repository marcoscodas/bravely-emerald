"""tools/deck/host_check.sh (can this computer run the game without the build container?) and the container-only NVIDIA step of
tools/deck/run.sh. ldd and ldconfig are replaced by stubs; nothing is installed or started."""
import os
import shutil
import subprocess
import tempfile
import unittest

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
HOST_CHECK = os.path.join(REPO, "tools", "deck", "host_check.sh")
RUN_SH = os.path.join(REPO, "tools", "deck", "run.sh")
ALL_LIBS = ["libX11.so.6", "libXext.so.6", "libpipewire-0.3.so.0"]


@unittest.skipUnless(os.name == "posix", "needs a Linux shell")
class HostCheckTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.bin = os.path.join(self.tmp, "bin")
        os.makedirs(self.bin)
        self.dist = os.path.join(self.tmp, "dist")
        os.makedirs(self.dist)
        open(os.path.join(self.dist, "pokeemerald"), "w").close()

    def stub(self, name, body):
        p = os.path.join(self.bin, name)
        with open(p, "w") as f:
            f.write("#!/bin/sh\n" + body + "\n")
        os.chmod(p, 0o755)

    def check(self, ldd_out="libc.so.6 => /lib/libc.so.6\n", ldd_rc=0, libs=ALL_LIBS, env=None):
        self.stub("ldd", "cat <<'EOF'\n%s\nEOF\nexit %d" % (ldd_out, ldd_rc))
        listing = "".join("\t%s (libc6) => /usr/lib32/%s\n" % (n, n) for n in libs)
        self.stub("ldconfig", "cat <<'EOF'\n%sEOF" % listing)
        e = {"PATH": self.bin + ":" + os.environ["PATH"]}
        e.update(env or {})
        script = '. "%s"; if deck_host_can_run; then echo YES; else echo "NO: $DECK_HOST_WHY"; fi' % HOST_CHECK
        r = subprocess.run(["sh", "-c", script], cwd=self.dist, env=e, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout.strip()

    def test_everything_present(self):
        self.assertEqual(self.check(), "YES")

    def test_wayland_instead_of_x11(self):
        self.assertEqual(self.check(libs=["libwayland-client.so.0", "libxkbcommon.so.0", "libpulse.so.0"]), "YES")

    def test_forced_container(self):
        out = self.check(env={"EMERALD_CONTAINER": "1"})
        self.assertTrue(out.startswith("NO:") and "EMERALD_CONTAINER" in out, out)

    def test_no_32bit_loader(self):
        out = self.check(ldd_out="not a dynamic executable", ldd_rc=1)
        self.assertTrue(out.startswith("NO:") and "loader" in out, out)

    def test_missing_library_or_old_glibc(self):
        out = self.check(ldd_out="libc.so.6 => not found\nversion GLIBC_2.43 not found")
        self.assertTrue(out.startswith("NO:") and "missing or too old" in out, out)

    def test_no_display_libraries(self):
        out = self.check(libs=["libpipewire-0.3.so.0"])
        self.assertTrue(out.startswith("NO:") and "X11 or Wayland" in out, out)

    def test_no_audio_library(self):
        out = self.check(libs=["libX11.so.6", "libXext.so.6"])
        self.assertTrue(out.startswith("NO:") and "audio" in out, out)

    def test_64bit_entries_do_not_count(self):
        self.stub("ldd", "echo ok")
        self.stub("ldconfig", "printf '\\tlibX11.so.6 (libc6,x86-64) => /usr/lib/libX11.so.6\\n\\tlibXext.so.6 (libc6,x86-64) => /x\\n\\tlibpulse.so.0 (libc6,x86-64) => /y\\n'")
        script = '. "%s"; if deck_host_can_run; then echo YES; else echo NO; fi' % HOST_CHECK
        r = subprocess.run(["sh", "-c", script], cwd=self.dist, env={"PATH": self.bin + ":" + os.environ["PATH"]}, capture_output=True, text=True)
        self.assertEqual(r.stdout.strip(), "NO")


@unittest.skipUnless(os.name == "posix", "run.sh needs a Linux shell")
class RunShHostTests(unittest.TestCase):
    def test_nvidia_step_is_skipped_outside_a_container(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        shutil.copy(RUN_SH, os.path.join(tmp, "run.sh"))
        game = os.path.join(tmp, "pokeemerald")
        with open(game, "w") as f:
            f.write("#!/bin/sh\necho started\n")
        os.chmod(game, 0o755)
        proc = os.path.join(tmp, "nvidia-version")
        open(proc, "w").write("NVRM version: test\n")
        env = {"PATH": os.environ["PATH"], "DECK_NVIDIA_PROC": proc}      # no DECK_HOST_ROOT, no CONTAINER_ID
        r = subprocess.run(["sh", os.path.join(tmp, "run.sh")], env=env, capture_output=True, text=True)
        self.assertEqual(r.stdout.strip(), "started")
        if not (os.path.exists("/run/.containerenv") or os.path.exists("/.dockerenv")):
            self.assertNotIn("WARNING", r.stderr)
            self.assertFalse(os.path.exists(os.path.join(tmp, "nvidia32")))

    def test_nvidia_step_runs_in_a_container(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        shutil.copy(RUN_SH, os.path.join(tmp, "run.sh"))
        game = os.path.join(tmp, "pokeemerald")
        with open(game, "w") as f:
            f.write("#!/bin/sh\necho started\n")
        os.chmod(game, 0o755)
        proc = os.path.join(tmp, "nvidia-version")
        open(proc, "w").write("NVRM version: test\n")
        env = {"PATH": os.environ["PATH"], "DECK_NVIDIA_PROC": proc, "CONTAINER_ID": "emerald-build"}
        r = subprocess.run(["sh", os.path.join(tmp, "run.sh")], env=env, capture_output=True, text=True)
        self.assertIn("WARNING: NVIDIA driver found", r.stderr)


if __name__ == "__main__":
    unittest.main()
