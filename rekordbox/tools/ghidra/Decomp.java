// Decompiles / lists references for addresses in the pre-analysed Ghidra project.
// Run through tools/gdec.ps1 (read-only, no re-analysis). Script args:
//   <output file> [xrefs] <VA or RVA> [more addresses...]
// RVAs (< image base) are rebased onto the program's image base.
// @category StemMixer
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.symbol.Reference;
import java.io.PrintWriter;

public class Decomp extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] all = getScriptArgs();
        PrintWriter out = new PrintWriter(all[0], "UTF-8");
        String[] args = java.util.Arrays.copyOfRange(all, 1, all.length);
        boolean xrefs = args.length > 0 && args[0].equals("xrefs");
        long base = currentProgram.getImageBase().getOffset();
        DecompInterface di = new DecompInterface();
        di.openProgram(currentProgram);
        for (int i = xrefs ? 1 : 0; i < args.length; i++) {
            long v = Long.decode(args[i]);
            if (v < base) v += base;
            Address a = toAddr(v);
            out.println("==== " + a + " (rva 0x" + Long.toHexString(v - base) + ")");
            if (xrefs) {
                int n = 0;
                for (Reference r : getReferencesTo(a)) {
                    Function f = getFunctionContaining(r.getFromAddress());
                    out.println("  " + r.getFromAddress() + "  " + r.getReferenceType()
                            + "  in " + (f == null ? "?" : f.getName() + " @ " + f.getEntryPoint()));
                    if (++n >= 200) { out.println("  ... (truncated at 200)"); break; }
                }
                if (n == 0) out.println("  no references");
                continue;
            }
            Function f = getFunctionContaining(a);
            if (f == null) { out.println("  no function contains this address"); continue; }
            out.println("function " + f.getName() + " @ " + f.getEntryPoint() + ", size " + f.getBody().getNumAddresses());
            DecompileResults r = di.decompileFunction(f, 120, monitor);
            out.println(r.decompileCompleted() ? r.getDecompiledFunction().getC() : "  decompile failed: " + r.getErrorMessage());
        }
        di.dispose();
        out.close();
    }
}
