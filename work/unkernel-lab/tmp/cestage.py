from pathlib import Path
import shutil
source=Path('../metal-bridge/src')
dst=Path('tmp/mercury/src')
shutil.copyfile('mercury/mercury.rs',dst/'mercury.rs')
p=dst/'lib.rs'
s=(source/'lib.rs').read_text()
def sub(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
sub('mod material;', 'mod material;\nmod mercury;')
sub('let siri = (64..74).contains(&profile);','let siri = (64..74).contains(&profile);\n    let mercury = matches!(profile, 150 | 151);')
sub('64..=73 => siri::NAMES[profile - 64],','64..=73 => siri::NAMES[profile - 64],\n        150..=151 => mercury::NAMES[profile - 150],')
sub('|| (siri || map) && profile.is_multiple_of(2);','|| (siri || map || mercury) && profile.is_multiple_of(2);')
sub('siri::check(&e, profile)?;', 'siri::check(&e, profile)?;\n    } else if mercury {\n        mercury::check(&e,profile,f.bitcode,params)?;')
sub('Type::Int(64) if self.siri || self.fixed','Type::Int(64) if self.siri || self.fixed || self.profile==150')
sub('Value::Arg(a) if self.siri && a.index() < 13','Value::Arg(a) if (self.profile == 150 && a.index()==7) || (self.profile==151 && a.index()<6) => Ok(format!("a{}",a.index())),\n            Value::Arg(a) if self.siri && a.index() < 13')
sub('Value::Arg(a) if self.map => maps::base(self.profile, a.index()),','Value::Arg(a) if matches!(self.profile,150|151) => mercury::base(self.profile,a.index()),\n            Value::Arg(a) if self.map => maps::base(self.profile, a.index()),')
sub('let fun = match op {','''let fun = match op {
            A::Texture(t) if self.profile==151 => return self.mercury_sample(c,t.op),
            A::Derivative(d) if self.profile==151 && c.args.len()==1 => match d.op{
                DerivativeOp::Dfdx=>"dpdx",
                DerivativeOp::Dfdy=>"dpdy",
                _=>return Err("Mercury derivative"),
            },''')
sub('if self.fixed && c.args.len() == 1 && !d.saturate && d.dst.lanes == d.src.lanes =>','if (self.fixed||matches!(self.profile,150|151)) && c.args.len() == 1 && !d.saturate && d.dst.lanes == d.src.lanes =>')
sub('siri::header(self.profile)?','siri::header(self.profile)?\n        } else if matches!(self.profile,150|151) {\n            mercury::header(self.profile)?')
sub('I::Alloca { .. } if self.fixed => continue,','''I::Alloca { .. } if self.fixed => continue,
                    I::Alloca {ty,count,..} if self.profile==150 && id.index()==0
                        && matches!(self.ty(*ty)?,Type::Float) && self.index(*count)?==1=>{
                        writeln!(code,"var cosOut:f32;").unwrap();
                        continue;
                    }
                    I::Call(c) if self.profile==150 &&
                        matches!(&c.callee,Callee::Air{op:A::Math(m),..} if m.f==M::SinCos) &&
                        matches!(&*c.args,[_,Value::Inst(i)] if i.index()==0) => {
                        let angle=val(&c.args[0])?;
                        writeln!(code,"cosOut=cos({angle});").unwrap();
                        format!("sin({angle})")
                    }
                    I::Load{ptr:Value::Inst(i),..} if self.profile==150 && i.index()==0 => "cosOut".to_string(),
                    I::Cast{op:CastOp::ZExt,v:Value::Arg(a)} if self.profile==150 && a.index()==7 => "a7".to_string(),
                    I::Gep{base:Value::Arg(a),indices,..} if matches!(self.profile,150|151) => {
                        self.mercury_gep(id,a.index(),indices)?;
                        continue;
                    }''')
sub('(self.siri || self.map || self.profile == 92)','(self.siri || self.map || self.profile == 92 || self.profile==150)')
p.write_text(s)
p=dst/'siri.rs'
s=(source/'siri.rs').read_text()
sub('    Matrix(String),',"""    Mesh {name:&'static str,words:usize,id:String},
    Matrix(String),""")
sub('            Self::Matrix(i) =>', '''            Self::Mesh{name,words,id}=>format!("{name}Data[({id})*{words}u+{}u]",p/4),
            Self::Matrix(i) =>''')
p.write_text(s)
