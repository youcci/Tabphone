from show import *
for a,n in sorted(named.items()):
 cl,met=n.split('::',1)
 if cl in ['CAPropertyAnimation','CAAnimation','CABasicAnimation','CASpringAnimation','CALayer','CAContext','CAPresentationModifier'] and re.search(sys.argv[1],met,re.I):print(hex(a),digest(a),finish(a)-a,n)
