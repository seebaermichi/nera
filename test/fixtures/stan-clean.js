// A stand-in for the nera-stan bin in the style-check tests, which build fake repos
// the real one would flag: every repo it is given is clean.
process.stderr.write('nera-stan: 0 problems (0 fixable with --fix)\n')
