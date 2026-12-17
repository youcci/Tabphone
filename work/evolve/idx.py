from pathlib import Path
p=Path('metal-bridge/src/siri.rs')
s=p.read_text()
a=s.index("impl Shader<'_> {")
s=s[:a]+'''pub(super) enum Index {
    Vertex { id: String, words: usize },
    Matrix(String),
    Color(String),
}

impl Index {
    pub(super) fn word(&self,p:usize)->String{
        match self {
            Self::Vertex{id,words}=>format!("geometry[({id} & 65535u)*{words}u+{}u]",p/4),
            Self::Matrix(i)=>format!("metalData[min({i},5u)*4u+{}u][{}]",p/16,p%16/4),
            Self::Color(i)=>{
                let index=format!("(min({i},2u)*2u+{}u)",p/4);
                format!("metalData[{index}/4u][{index}%4u]")
            }
        }
    }
}

'''+s[a:]
a=s.index('                    Some(format!(')
b=s.index('\n                )',a)
s=s[:a]+'''                    Some(Index::Vertex{id:self.val(*vid)?,words:stride/4}),'''+s[b:]
s=s.replace('Some(format!("metalData[min({},5u)*4u+", self.val(*i)?))','Some(Index::Matrix(self.val(*i)?))').replace('Some(format!("colors[min({},2u)*2u+", self.val(*i)?))','Some(Index::Color(self.val(*i)?))')
p.write_text(s)
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('indexed: std::collections::BTreeMap<usize, String>', 'indexed: std::collections::BTreeMap<usize, siri::Index>')
a=s.index('            let w = match v {')
b=s.index('            parts.push(match s {',a)
s=s[:a]+'''            let w = if let Value::Inst(id)=v && let Some(index)=self.indexed.get(&id.index()) {
                index.word(p)
            }else{
                format!("metalData[{}][{}]",p/16,p%16/4)
            };
'''+s[b:]
s=s.replace('11 and 12 translate framebuffer luminance and the remaining profiles handle MPSImage.', '11 and 12 translate framebuffer luminance. Profiles 13..64 target\n    // MPSImage filters and 64..74 cover the SiriUICore stages.')
p.write_text(s)
